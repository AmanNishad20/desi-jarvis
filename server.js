import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import 'dotenv/config';

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025';
// Normal (non-live) text model used by the "Draw this" fallback and diagram auto-repair.
const DIAGRAM_MODEL = process.env.DIAGRAM_MODEL || 'gemini-2.5-flash';
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');

// Never let a stray error kill the server.
process.on('uncaughtException', (e) => console.error('Uncaught exception:', e));
process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));

if (!GEMINI_API_KEY) {
  console.warn('GEMINI_API_KEY not set in .env — clients must provide an API key in Settings.');
}

function getAi(apiKey) {
  const key = (apiKey || GEMINI_API_KEY || '').trim();
  if (!key) {
    throw Object.assign(new Error('GEMINI_API_KEY is not set in .env. Add it to .env and restart the server.'), { status: 401 });
  }
  return new GoogleGenAI({ apiKey: key });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- errors
function friendlyError(e) {
  const raw = String(e?.message || e || 'Unknown error');
  const s = raw.toLowerCase();
  let kind = 'unknown';
  let message = 'Something went wrong talking to Gemini.';
  let hint = 'Check the debug log or server terminal for details, then try again.';

  if (/no gemini api key|gemini_api_key|api key|api_key|unauthenticated|\b401\b|\b403\b|permission_denied|permission denied/.test(s)) {
    kind = 'auth'; message = 'Gemini API key is missing or rejected.';
    hint = 'Check GEMINI_API_KEY in your .env file, make sure it is active, then restart the server.';
  } else if (/\b429\b|quota|resource_exhausted|rate limit|too many requests/.test(s)) {
    kind = 'quota'; message = 'Gemini quota or rate limit reached.';
    hint = 'Wait a minute and try again, or check your usage limits in Google AI Studio.';
  } else if (/etimedout|timeout|timed out|aborted/.test(s)) {
    kind = 'timeout'; message = 'Request to Gemini timed out.';
    hint = 'Check your internet connection and try again.';
  } else if (/enotfound|econnreset|econnrefused|fetch failed|network|socket hang up|getaddrinfo/.test(s)) {
    kind = 'network'; message = 'The server cannot reach Google.';
    hint = 'Check your internet connection and firewall or proxy settings.';
  } else if (/\b404\b|not found|not supported|unsupported|is not found for api version|invalid model|\bmodel\b/.test(s)) {
    kind = 'model'; message = 'Model not found or does not support this API.';
    hint = 'Check GEMINI_MODEL or DIAGRAM_MODEL in your .env file and restart the server.';
  } else if (/\b400\b|invalid argument|invalid_argument/.test(s)) {
    kind = 'badrequest'; message = 'Gemini rejected the request settings.';
    hint = 'Try turning off Google Search or Auto diagrams in Settings, or check your system instruction.';
  }
  const status = { auth: 401, quota: 429, timeout: 504, model: 404, network: 503, badrequest: 400 }[kind] || 502;
  return { kind, message, hint, detail: raw.slice(0, 500), status };
}

// ---------------------------------------------------------------- prompts
const LIVE_DIAGRAM_HINT = `
You can draw diagrams for the user by calling the tool show_diagram with valid Mermaid code.
Call it whenever you explain a process, architecture, relationship, timeline, comparison, hierarchy, or numbers that a picture would clarify.
Call the tool first, then keep explaining out loud in natural speech. Do not read the Mermaid code aloud.
Mermaid rules: keep node labels short; wrap any label containing punctuation or parentheses in double quotes; no HTML; no markdown fences.
Good types: flowchart TD, sequenceDiagram, mindmap, timeline, pie, classDiagram, stateDiagram-v2, erDiagram, xychart-beta.`.trim();

const SEARCH_HINT = 'When the user asks about recent events or facts that may have changed, use Google Search.';

const DIAGRAM_SYSTEM = `You turn a topic into ONE valid Mermaid diagram.
Return ONLY JSON: {"title": string, "code": string}.
"code" is raw Mermaid source: no markdown fences, no HTML.
Pick the best type: flowchart TD, sequenceDiagram, mindmap, timeline, pie, classDiagram, stateDiagram-v2, erDiagram, gantt, or xychart-beta.
Rules: short labels (max ~5 words); wrap any label containing punctuation, parentheses or colons in double quotes; use simple ASCII ids (A, B, C1...); at most about 15 nodes; prefer top-down layouts.
If you are given broken code and an error message, return a corrected version of that diagram with the same meaning.`;

const TOOLS = {
  diagram: {
    functionDeclarations: [{
      name: 'show_diagram',
      description: 'Show a Mermaid diagram or chart to the user on screen to help explain a concept.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Short title of the diagram.' },
          mermaid_code: { type: Type.STRING, description: 'Valid Mermaid source code, without markdown fences.' },
        },
        required: ['title', 'mermaid_code'],
      },
    }],
  },
  search: { googleSearch: {} },
};

function cleanMermaid(code = '') {
  return String(code)
    .replace(/^\s*```(?:mermaid)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

// ---------------------------------------------------------------- diagram fallback (plain text model)
async function generateDiagram({ topic, context, previousCode, error, apiKey, diagramModel }) {
  let prompt = '';
  if (previousCode) {
    prompt = `Fix this Mermaid diagram.\nTitle/topic: ${topic || '(none)'}\nError:\n${(error || '').slice(0, 800)}\nBroken code:\n${previousCode.slice(0, 4000)}`;
  } else {
    prompt = `Topic to draw: ${topic?.trim() || '(use the conversation below)'}\n`;
    if (context?.trim()) prompt += `\nRecent conversation for context:\n${context.slice(-3500)}`;
  }

  const client = getAi(apiKey);
  const res = await client.models.generateContent({
    model: (diagramModel || DIAGRAM_MODEL).trim(),
    contents: prompt,
    config: { systemInstruction: DIAGRAM_SYSTEM, responseMimeType: 'application/json', temperature: 0.2 },
  });

  let text = (res.text || '').trim();
  let title = topic?.trim().slice(0, 80) || 'Diagram';
  let code = '';
  try {
    const parsed = JSON.parse(text.replace(/^```json\s*|\s*```$/g, ''));
    title = parsed.title || title;
    code = cleanMermaid(parsed.code);
  } catch {
    code = cleanMermaid(text); // model answered with raw mermaid
  }
  if (!code) throw new Error('The model returned an empty diagram.');
  return { title, code };
}

// ---------------------------------------------------------------- HTTP
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function readBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleDiagram(req, res) {
  const json = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  let body;
  try { body = JSON.parse((await readBody(req)) || '{}'); }
  catch { return json(400, { error: { message: 'Invalid request.', hint: 'Reload the page and try again.' } }); }

  const { topic = '', context = '', previousCode = '', error = '', apiKey = '', diagramModel = '' } = body;
  if (!topic.trim() && !context.trim() && !previousCode.trim()) {
    return json(400, { error: { message: 'Nothing to draw yet.', hint: 'Ask Gemini to explain something first.' } });
  }
  try {
    json(200, await generateDiagram({ topic, context, previousCode, error, apiKey, diagramModel }));
  } catch (e) {
    console.error('Diagram error:', e?.message || e);
    const f = friendlyError(e);
    json(f.status, { error: f });
  }
}

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/config') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ model: DEFAULT_MODEL, diagramModel: DIAGRAM_MODEL, hasServerKey: !!GEMINI_API_KEY }));
    }
    if (pathname === '/api/diagram' && req.method === 'POST') return handleDiagram(req, res);

    const rel = pathname === '/' ? '/index.html' : pathname;
    const filePath = path.join(PUBLIC_DIR, path.normalize(rel));
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }

    const data = await readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.png' ? 'public, max-age=3600' : 'no-cache',
    });
    res.end(data);
  } catch (e) {
    const code = e?.code === 'ENOENT' ? 404 : 500;
    if (code === 500) console.error('HTTP error:', e?.message || e);
    res.writeHead(code, { 'Content-Type': 'text/plain' });
    res.end(code === 404 ? 'Not found' : 'Internal server error');
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Stop the other process or set PORT=3001 in .env.`);
  else console.error('Server error:', e);
  process.exit(1);
});

// ---------------------------------------------------------------- WebSocket <-> Gemini Live
// Browser -> server: connect | audio | audioEnd | text | disconnect
// Server -> browser: ready | gemini | diagram | warning | error | closed
const wss = new WebSocketServer({ server });
wss.on('error', (e) => console.error('WebSocket server error:', e?.message || e));

wss.on('connection', (ws) => {
  console.log('Browser connected');
  let session = null;
  let sessionId = 0;

  const send = (obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

  const closeSession = () => {
    sessionId++;
    try { session?.close(); } catch {}
    session = null;
  };

  function buildConfig(opts, tools) {
    const parts = [];
    if (opts.systemInstruction?.trim()) parts.push(opts.systemInstruction.trim());
    if (tools.includes(TOOLS.diagram)) parts.push(LIVE_DIAGRAM_HINT);
    if (tools.includes(TOOLS.search)) parts.push(SEARCH_HINT);

    const config = {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },          // lets sessions run longer
      sessionResumption: opts.resumeHandle ? { handle: opts.resumeHandle } : {},
    };
    if (opts.voice) config.speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voice } } };
    if (parts.length) config.systemInstruction = parts.join('\n\n');
    if (tools.length) config.tools = tools;
    return config;
  }

  async function answerToolCalls(calls, attempt = 0) {
    const s = session;
    if (!s) { if (attempt < 10) setTimeout(() => answerToolCalls(calls, attempt + 1), 100); return; }
    try {
      const functionResponses = [];
      for (const call of calls) {
        if (call.name === 'show_diagram') {
          const code = cleanMermaid(call.args?.mermaid_code);
          const title = String(call.args?.title || 'Diagram').slice(0, 100);
          if (code) send({ type: 'diagram', source: 'live', title, code });
          functionResponses.push({ id: call.id, name: call.name, response: { result: code ? 'The diagram is now shown to the user.' : 'Empty diagram.' } });
        } else {
          functionResponses.push({ id: call.id, name: call.name, response: { error: 'Unknown tool.' } });
        }
      }
      s.sendToolResponse({ functionResponses });
    } catch (e) {
      console.error('Tool response failed:', e?.message || e);
      send({ type: 'error', ...friendlyError(e), nonFatal: true });
    }
  }

  async function connectGemini(opts) {
    closeSession();
    const id = sessionId;
    const model = (opts.model || DEFAULT_MODEL).trim();
    console.log('Connecting to Gemini with model:', model);

    const wanted = [];
    if (opts.diagrams !== false) wanted.push(TOOLS.diagram);
    if (opts.search) wanted.push(TOOLS.search);

    // Tier 1: everything requested. Tier 2: no tools (for models that reject them).
    const tiers = [{ tools: wanted, degraded: false }];
    if (wanted.length) tiers.push({ tools: [], degraded: true });

    let lastErr;
    for (const tier of tiers) {
      if (id !== sessionId) return;

      let settle;
      const attempt = { stable: false };
      const setup = new Promise((res, rej) => { settle = { res, rej }; });
      setup.catch(() => {});

      try {
        const client = getAi(opts.apiKey);
        const s = await client.live.connect({
          model,
          config: buildConfig(opts, tier.tools),
          callbacks: {
            onopen: () => console.log('Gemini session opened'),
            onmessage: (msg) => {
              if (id !== sessionId) return;
              if (msg.setupComplete) { attempt.stable = true; settle.res(); }
              if (msg.toolCall?.functionCalls?.length) answerToolCalls(msg.toolCall.functionCalls);
              send({ type: 'gemini', msg });
            },
            onerror: (e) => {
              console.error('Gemini error:', e?.message || e);
              if (!attempt.stable) settle.rej(e instanceof Error ? e : new Error(e?.message || String(e)));
              else if (id === sessionId) send({ type: 'error', ...friendlyError(e), nonFatal: true });
            },
            onclose: (e) => {
              console.log('Gemini session closed:', e?.code, e?.reason);
              if (!attempt.stable) {
                settle.rej(new Error(e?.reason || `Connection closed (code ${e?.code})`));
                return;
              }
              if (id === sessionId) {
                session = null;
                send({ type: 'closed', code: e?.code, reason: e?.reason || '' });
              }
            },
          },
        });

        if (id !== sessionId) { try { s.close(); } catch {} return; }
        session = s;

        // Wait for setupComplete (or fail fast if Gemini closes the socket because of the config).
        const outcome = await Promise.race([setup.then(() => 'ok'), sleep(2500).then(() => 'timeout')]);
        if (outcome === 'timeout') attempt.stable = true; // assume healthy if setupComplete isn't surfaced

        if (tier.degraded) send({ type: 'warning', message: 'Connected without the diagram tool / Google Search (this model rejected them). Use the Draw button for diagrams.' });
        send({ type: 'ready', model, degraded: tier.degraded });
        return;
      } catch (e) {
        lastErr = e;
        try { session?.close(); } catch {}
        if (id === sessionId) session = null;
        const f = friendlyError(e);
        console.error(`Connect attempt failed (${tier.degraded ? 'no tools' : 'full'}):`, f.detail);
        if (['auth', 'quota', 'network'].includes(f.kind)) break;
      }
    }
    if (id === sessionId) send({ type: 'error', ...friendlyError(lastErr), model });
  }

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return send({ type: 'error', kind: 'unknown', message: 'Server received invalid data from the browser.', hint: 'Reload the page.' }); }

    try {
      switch (msg.type) {
        case 'connect': await connectGemini(msg); break;
        case 'audio':
          session?.sendRealtimeInput({ audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' } });
          break;
        case 'audioEnd': session?.sendRealtimeInput({ audioStreamEnd: true }); break;
        case 'text':
          if (!session) return send({ type: 'error', kind: 'unknown', message: 'Not connected to Gemini yet.', hint: 'Press the mic button or Connect first.', nonFatal: true });
          session.sendRealtimeInput({ text: msg.text });
          break;
        case 'disconnect':
          closeSession();
          send({ type: 'closed', code: 1000, reason: 'Disconnected by user' });
          break;
      }
    } catch (e) {
      console.error('Handler error:', e);
      send({ type: 'error', ...friendlyError(e), nonFatal: true });
    }
  });

  ws.on('error', (e) => console.error('Browser socket error:', e?.message || e));
  ws.on('close', () => { console.log('Browser disconnected'); closeSession(); });
});

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log(`Live model: ${DEFAULT_MODEL}  |  Diagram fallback model: ${DIAGRAM_MODEL}`);
});

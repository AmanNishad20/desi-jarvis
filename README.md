# LumIQ — Comic Voice & Diagram Assistant

A lightweight Node.js + WebSocket proxy and responsive **comic-book style** web app for real-time voice and text conversations with **LumIQ** (powered by Google's Gemini Live API), featuring automatic **Mermaid** diagram generation.

## Features

- **Real-Time Voice & Text**: Bidirectional audio streaming (PCM16 16kHz in / 24kHz out) with live transcription and instant voice interruption (barge-in).
- **Comic / Cartoon Responsive UI**: Full-width desktop layout and mobile-friendly controls with Light/Dark/Auto themes, speech-bubble chat, and header quick-actions (Connect/Disconnect, Silence AI, Download, Clear, Debug Log, Settings).
- **Automatic Concept Diagrams**: Automatically generates Mermaid diagrams when explaining concepts, with inline `+`/`-` zoom, fullscreen modal zoom, SVG export, code copy, and one-click redraw.
- **Configurable via `.env`**: API key and models are configured cleanly on the server.

## Project Structure

```text
.
├── server.js                  # Static HTTP server + WebSocket proxy to Gemini Live
├── package.json               # Dependencies and start script
├── .env                       # API key, models, and port (not committed)
└── public/
    ├── index.html             # Comic-style responsive UI & client logic
    ├── audio-processor.js     # AudioWorklet PCM capture processor
    ├── manifest.webmanifest   # PWA manifest
    ├── sw.js                  # Service worker for offline shell & Mermaid cache
    └── icons/                 # App icons
```

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure `.env`

Create a `.env` file in the project root:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash-native-audio-preview-12-2025
DIAGRAM_MODEL=gemini-2.5-flash
PORT=3000
```

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Yes | — | Your Google Gemini API key |
| `GEMINI_MODEL` | No | `gemini-2.5-flash-native-audio-preview-12-2025` | Gemini Live API model ID |
| `DIAGRAM_MODEL` | No | `gemini-2.5-flash` | Model used for diagram fallback & syntax auto-repair |
| `PORT` | No | `3000` | Local server port |

### 3. Run

```bash
npm start
```

Open `http://localhost:3000` in your browser (microphone access requires `localhost` or `https://`).

## Endpoints & Protocol

- `GET /config` — Returns `{ model, diagramModel, hasServerKey }`.
- `POST /api/diagram` — Generates or repairs a Mermaid diagram `{ title, code }`.
- **WebSocket** (`/`):
  - **Client → Server**: `connect`, `audio`, `audioEnd`, `text`, `disconnect`
  - **Server → Client**: `ready`, `gemini`, `diagram`, `warning`, `error`, `closed`

## License

MIT

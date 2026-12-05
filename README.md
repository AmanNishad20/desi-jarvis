# gemini-live-proxy

A lightweight Node.js proxy that bridges a browser client with Google's Gemini Live API over WebSockets. It enables real-time audio and text conversations with Gemini from a web frontend.

## Project structure

```
.
├── server.js         # HTTP static server + WebSocket proxy to Gemini Live
├── .env              # Environment variables (API key, model)
├── package.json      # Dependencies and start script
├── public/
│   ├── index.html    # Browser client UI
│   └── audio-processor.js  # Audio capture/playback helpers
└── README.md
```

## Prerequisites

- Node.js (ES modules supported, v18+ recommended)
- A [Google Gemini API key](https://makersuite.google.com/app/apikey)

## Installation

```bash
npm install
```

## Configuration

Create a `.env` file in the project root:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash-native-audio-preview-12-2025   # optional
PORT=3000                                                   # optional
```

- `GEMINI_API_KEY` — required. Your Google Gemini API key.
- `GEMINI_MODEL` — optional. Defaults to `gemini-2.5-flash-native-audio-preview-12-2025`.
- `PORT` — optional. Defaults to `3000`.

> **Security:** Never commit your `.env` file. Add it to `.gitignore`.

## Usage

Start the server:

```bash
npm start
```

Open your browser to `http://localhost:3000`.

## Protocol

The WebSocket server accepts JSON messages from the browser:

| Message | Description |
|---------|-------------|
| `{type:'connect', model, voice, systemInstruction}` | Connect to a Gemini Live session |
| `{type:'audio', data}` | Send base64-encoded PCM16 16kHz audio |
| `{type:'audioEnd'}` | Signal end of audio stream |
| `{type:'text', text}` | Send a text message |
| `{type:'disconnect'}` | Close the Gemini session |

Server responses:

| Message | Description |
|---------|-------------|
| `{type:'ready', model}` | Session established |
| `{type:'gemini', msg}` | Raw message from Gemini |
| `{type:'error', message}` | Error occurred |
| `{type:'closed', code, reason}` | Session closed |

The server also serves `GET /config`, returning `{ model }` for the frontend.

## License

MIT
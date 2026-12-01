# ContextBridge

**ContextBridge** lets you read an ongoing conversation in any major LLM web interface and continue it seamlessly in a **new chat** or a **different LLM** without losing code, decisions, constraints, or momentum.

It consists of three zero-dependency components built on standard ES modules and Chrome Manifest V3:

1. **Chrome / Arc / Edge Extension (`extension/`)** — Extracts live conversation turns directly from the active browser tab as clean Markdown, builds a lossless **Context Capsule**, opens a new chat tab (on the same or a different provider), and injects the capsule directly into the composer.
2. **Local Companion App (`companion/server.mjs`)** — A local Node.js server (`http://127.0.0.1:4789`) providing persistent conversation archiving, full-text search across every past turn and code block, manual transcript/JSON import, and optional BYOK AI distillation.
3. **Stdio MCP Server (`companion/mcp.mjs`)** — Exposes your archived browser chats as Model Context Protocol (MCP) tools so desktop and coding agents (Claude Desktop, Cursor, Antigravity, etc.) can search and fetch exact turns from previous browser chats on demand.

---

## Table of Contents

- [Why ContextBridge?](#why-contextbridge)
- [Architecture & Project Structure](#architecture--project-structure)
- [Supported LLM Platforms](#supported-llm-platforms)
- [How the Zero-Loss Capsule Engine Works](#how-the-zero-loss-capsule-engine-works)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Using ContextBridge](#using-contextbridge)
- [Companion REST API Reference](#companion-rest-api-reference)
- [MCP Server Integration](#mcp-server-integration)
- [Privacy & Local Storage](#privacy--local-storage)
- [Testing & Verification](#testing--verification)
- [Troubleshooting](#troubleshooting)

---

## Why ContextBridge?

Long LLM sessions degrade over time: context windows fill up, responses slow down, threads hit message caps, or you want to hand off a task from one model (e.g., ChatGPT) to another (e.g., Claude or Gemini).

Simply asking the current model to "summarize our chat" frequently drops exact file paths, CLI commands, API schemas, code blocks, and rejected approaches. **ContextBridge** solves this by:

* **Extracting rich DOM content cleanly** — Preserves fenced code blocks with language tags, inline code, tables, lists, blockquotes, and links while stripping UI buttons (*Copy code*, *Regenerate*, etc.).
* **Preserving technical artifacts verbatim** — Never paraphrases code snippets, file paths, or URLs.
* **Archiving everything locally** — Saves the complete raw transcript locally so nothing is ever discarded, even when a condensed capsule is used.

---

## Architecture & Project Structure

```text
context-bridge/
├── package.json                        # Scripts: start, mcp, test (Node >= 20, zero runtime deps)
├── README.md
├── extension/                          # Chrome / Arc / Edge Manifest V3 Extension (no build step)
│   ├── manifest.json                   # MV3 permissions & host permissions
│   ├── background.js                   # Service worker: capture, companion sync, tab launch & inject
│   ├── icons/                          # Extension icons (16px, 48px, 128px)
│   ├── lib/
│   │   └── capsule-engine.js           # Single-source-of-truth Context Capsule Engine (ESM)
│   ├── content/
│   │   ├── extractors.js               # Provider-specific + universal DOM extractors & HTML->MD
│   │   └── injector.js                 # Composer finder, paste/input injector & floating toast
│   └── popup/
│       ├── popup.html                  # Extension popup UI
│       ├── popup.css                   # Dark theme styles
│       └── popup.js                    # Live preview, mode controls, chunk pager, copy/export
├── companion/                          # Local Companion App & Archive Server
│   ├── server.mjs                      # HTTP server (default http://127.0.0.1:4789)
│   ├── store.mjs                       # Persistent JSON archive & full-text turn search
│   ├── distiller.mjs                   # Optional BYOK LLM distillation (OpenAI / Anthropic / Gemini)
│   ├── mcp.mjs                         # Zero-dependency stdio MCP server
│   └── public/                         # Companion Web Dashboard UI
│       ├── index.html
│       ├── styles.css
│       └── app.js
└── tests/                              # Node built-in test runner suites (`node --test`)
    ├── capsule-engine.test.mjs
    ├── extractors.test.mjs
    ├── store.test.mjs
    └── server.test.mjs
```

### Data Flow

```text
[Active LLM Tab]
      │  (1) Read DOM via content/extractors.js -> clean Markdown turns
      ▼
[Extension Popup / Background Worker]
      │  (2) Build Context Capsule via lib/capsule-engine.js
      ├──────────────────────────────────────────┐
      ▼ (optional sync)                          ▼ (target = New Chat)
[Companion Server :4789]               [Open Target LLM Tab]
  • Saves verbatim JSON in data/         • Waits for SPA hydration
  • Full-text search across all turns    • Injects capsule via content/injector.js
  • Optional BYOK AI distillation        • Also copies to clipboard as backup
  • Exposes MCP tools (companion/mcp.mjs)
```

---

## Supported LLM Platforms

| Platform | Read Active Chat | Open & Inject New Chat | Notes |
| :--- | :---: | :---: | :--- |
| **ChatGPT** (`chatgpt.com`, `chat.openai.com`) | Yes | Yes (`https://chatgpt.com/`) | Extracts `[data-message-author-role]` & `conversation-turn` nodes |
| **Claude** (`claude.ai`) | Yes | Yes (`https://claude.ai/new`) | Extracts user messages & Claude response blocks |
| **Google Gemini** (`gemini.google.com`) | Yes | Yes (`https://gemini.google.com/app`) | Extracts `user-query` & `model-response` elements |
| **Google AI Studio** (`aistudio.google.com`) | Yes | Yes (`https://aistudio.google.com/prompts/new_chat`) | Extracts `ms-chat-turn` / `[data-turn-role]` |
| **DeepSeek** (`chat.deepseek.com`) | Yes | Yes (`https://chat.deepseek.com/`) | Extracts `.ds-message` / markdown blocks |
| **Perplexity** (`www.perplexity.ai`) | Yes | Yes (`https://www.perplexity.ai/`) | Extracts query & answer blocks |
| **Grok** (`grok.com`) | Yes | Yes (`https://grok.com/`) | Uses universal extractor + Grok composer injection |
| **Other Web Chats** | Heuristic / Selection | Clipboard / `.md` | Fallback selector matching + highlighted text selection |

---

## How the Zero-Loss Capsule Engine Works

[extension/lib/capsule-engine.js](extension/lib/capsule-engine.js) builds a continuation prompt according to the selected mode:

### 1. Smart Lossless Capsule (`smart`, Default)
* **Short-chat fast path**: If the entire formatted conversation fits within `maxChars` (default `36,000` characters), **every single turn is kept 100% verbatim** alongside extracted signals (Primary Goal and referenced file paths).
* **Long-chat lossless compaction**: When a conversation exceeds `maxChars`, the capsule compiles:
  1. **Continuation Preamble**: Source LLM, original title, turn count, URL, capture timestamp, and explicit instructions for the receiving LLM not to waste tokens re-summarizing.
  2. **Goal, Decisions & Constraints**: Deterministically extracted primary goal, latest user request, constraint/decision sentences (`must`, `never`, `always`, `avoid`, `instead of`, `prefer`, etc.), file paths, and URLs.
  3. **Optional Distilled Technical State**: If AI distillation is enabled (with a local BYOK key in the Companion App), an LLM summarizes *only* the older turns into a dense technical brief.
  4. **Verbatim Technical Artifacts Vault**: Every fenced code block from older turns is preserved **verbatim** (deduplicated and tagged with turn numbers, prioritized by recency if near the character budget).
  5. **Earlier Turn Timeline**: Compact one-line-per-turn digest of turns prior to the recent window.
  6. **Recent Verbatim Window**: The last $N$ turns (default `6`, configurable from `1` to `50`) included **100% verbatim** to maintain exact tone, formatting, and active task momentum.

### 2. Full Verbatim (`verbatim`)
Includes the continuation preamble followed by every turn in full Markdown without compaction.

### 3. Chunked Transfer (`chunked`)
Splits oversized conversations on turn boundaries (never splitting inside turns unless a single turn exceeds the chunk limit, default `22,000` characters) into numbered parts:
* Parts `1` through `N-1` end with instructions telling the LLM to reply only with `READY FOR PART <k>` and wait.
* Part `N` ends with `[ContextBridge Transfer Complete]` and instructs the LLM to proceed.

---

## Prerequisites

* **Chromium-based browser** (Chrome, Arc, Brave, or Edge) for the extension.
* **Node.js `>= 20.0.0`** (tested on Node `v22.18.0`) — only required if you want to run the Local Companion Server, MCP server, or test suite. There are **no external npm packages to install**.

---

## Quick Start

### 1. Load the Browser Extension (No Build Step)
1. Open `chrome://extensions` (or `arc://extensions` / `edge://extensions`).
2. Toggle **Developer mode** ON (top right).
3. Click **Load unpacked**.
4. Select the `extension` folder inside this repository:
   ```text
   <path-to-repo>/context-bridge/extension
   ```
5. Pin **ContextBridge** to your browser toolbar.

> The extension works **standalone** right away. Starting the Companion App adds persistent disk archiving, cross-chat full-text search, manual JSON/text import, and optional AI distillation.

### 2. Start the Local Companion App (Optional)
```bash
cd context-bridge
npm start
```
The server starts on `http://127.0.0.1:4789` (configurable via `PORT` and `HOST` environment variables):
```bash
PORT=4789 HOST=127.0.0.1 node companion/server.mjs
```
Open **`http://127.0.0.1:4789`** in your browser to access the Companion Dashboard.

---

## Using ContextBridge

### Workflow A: 1-Click Browser Handoff (Extension)
1. Open any ongoing conversation in ChatGPT, Claude, Gemini, AI Studio, DeepSeek, Perplexity, or Grok.
2. Click the **ContextBridge** extension icon. It automatically captures the active tab and displays:
   * Chat title and detected provider
   * Turn count, code block count, and `Raw Tokens → Capsule Tokens`
3. Choose your options:
   * **Capsule Mode**: `Smart Lossless Capsule`, `Full Verbatim Transcript`, or `Chunked Transfer`
   * **Recent Verbatim Turns**: Number of most recent turns to keep verbatim (default `6`)
   * **Continue In**: `Same LLM (New Chat)`, any other supported provider, or `Clipboard Only`
   * **Next Instruction (Optional)**: Tell the new chat exactly what to do immediately upon receiving the context
   * **AI-distill older turns**: Uses your local Companion BYOK key (requires Companion server running)
   * **Auto-submit in new chat**: Automatically clicks Send after injecting (leave unchecked to review before sending)
4. Click **Continue in New Chat** (or **Copy** / **.md**).
5. ContextBridge opens the target LLM in a new tab, waits for the input box to mount, injects the capsule, and displays a confirmation toast.

### Workflow B: Search, Import & Inspect (Companion Dashboard)
Open `http://127.0.0.1:4789`:
* **Search across all chats**: Type in the sidebar search box to filter conversations *and* search full-text across every individual turn and code block (`Turn Matches`).
* **Import existing chats (`+ Import`)**: Paste any raw `User: ... / Assistant: ...` transcript, ChatGPT `conversations.json` export, or Claude export JSON to archive and build a capsule.
* **Inspect & rebuild**: View every verbatim turn, tweak mode/recent turns/follow-up instructions, copy, or download as `.md`.
* **Optional BYOK AI Distillation (`Settings`)**: Configure an API key for:
  * **OpenAI** (default model: `gpt-4o-mini`)
  * **Anthropic** (default model: `claude-3-5-haiku-latest`)
  * **Google Gemini** (default model: `gemini-2.0-flash`)

---

## Companion REST API Reference

Base URL: `http://127.0.0.1:4789`

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check and archived conversation count (`{ ok, service, archivedCount }`). |
| `GET` | `/api/conversations?q=&provider=` | List archived conversation metadata filtered by search text and/or provider. |
| `POST` | `/api/conversations` | Save a conversation and build a capsule. Accepts `{ conversation, options }` or `{ rawText, meta, options }`. |
| `GET` | `/api/conversations/:id` | Fetch a full verbatim conversation record by ID. |
| `DELETE` | `/api/conversations/:id` | Delete an archived conversation from disk and index. |
| `POST` | `/api/capsule/build` | Build/rebuild a capsule from `{ conversation }` or `{ conversationId }` with `{ options }`. Supports `options.useAiDistill`. |
| `GET` | `/api/search?q=&limit=25` | Full-text search across every turn of all archived conversations. |
| `GET` | `/api/settings` | Return current BYOK settings (`llmProvider`, `model`, `hasApiKey`, `maskedKey`). |
| `POST` | `/api/settings` | Save `{ llmProvider, model, apiKey }` (`__UNCHANGED__` preserves existing key). |

---

## MCP Server Integration

[companion/mcp.mjs](companion/mcp.mjs) is a lightweight stdio JSON-RPC 2.0 MCP server backed by the same local archive (`data/` by default, or `CONTEXT_BRIDGE_DATA_DIR`).

### Exposed Tools
* `list_archived_chats({ q?, provider? })` — Lists captured browser conversations.
* `search_archived_chats({ query, limit? })` — Searches across all archived turns and code blocks.
* `get_chat_turns({ conversationId, startTurn?, endTurn? })` — Retrieves exact verbatim turns by 1-based range.

### Example MCP Client Configuration
Add to your MCP client config (e.g., Claude Desktop / Cursor):
```json
{
  "mcpServers": {
    "context-bridge": {
      "command": "node",
      "args": ["/absolute/path/to/context-bridge/companion/mcp.mjs"],
      "env": {
        "CONTEXT_BRIDGE_DATA_DIR": "/absolute/path/to/context-bridge/data"
      }
    }
  }
}
```

---

## Privacy & Local Storage

* **100% local by default**: Captured chats are stored in Chrome `chrome.storage.local` (last 25 items) and, when the Companion server is running, in `context-bridge/data/`:
  * `data/index.json` — Searchable conversation metadata index
  * `data/conversations/<id>.json` — Full verbatim conversation JSON files
  * `data/settings.json` — Local BYOK distillation settings
* **No telemetry or third-party servers**: Network requests only occur if you explicitly enable AI distillation with your own API key (calling OpenAI, Anthropic, or Gemini directly).
* **Masked API keys**: `GET /api/settings` never returns your raw API key—only `hasApiKey` and a masked preview (`xxxx...yyyy`).

---

## Testing & Verification

Run the built-in Node test suite (`node:test`):
```bash
cd context-bridge
npm test
```

### Test Suites
* [tests/capsule-engine.test.mjs](tests/capsule-engine.test.mjs) — Transcript parsing (including fenced code safety), ChatGPT/Claude JSON import, artifact deduplication, signal extraction, smart compression, and chunked splitting.
* [tests/extractors.test.mjs](tests/extractors.test.mjs) — Provider detection, HTML-to-Markdown conversion, UI chrome filtering, and ChatGPT/Claude/Gemini DOM extraction.
* [tests/store.test.mjs](tests/store.test.mjs) — Persistence, full-text turn search, settings masking/preservation, and deletion.
* [tests/server.test.mjs](tests/server.test.mjs) — Companion REST API endpoints, mocked AI distillation, and static asset serving.

---

## Troubleshooting

* **"No conversation turns detected on this page"**:
  * Make sure the active tab is a loaded chat thread (not a settings page or blank home screen).
  * If a provider updates its DOM structure, highlight the conversation text on the page and click **Read Active Chat**—the universal extractor falls back to your selection—or paste the text into the Companion Dashboard's **+ Import** modal.
* **Composer did not auto-paste in the new tab**:
  * Some single-page apps take extra time to hydrate or block synthetic paste events. ContextBridge automatically copies the capsule to your clipboard as a fallback—just press `Cmd+V` (`Ctrl+V`) in the new chat input box.
* **Extension shows `Standalone` instead of `Companion Online`**:
  * Start the Companion server with `npm start` inside `context-bridge/` and reopen the extension popup.

## Author

Abhishek Singh — [abhikusi73@gmail.com](mailto:abhikusi73@gmail.com)

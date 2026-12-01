import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArchiveStore } from './store.mjs';
import { formatTurnMarkdown } from '../extension/lib/capsule-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.CONTEXT_BRIDGE_DATA_DIR || path.resolve(__dirname, '../data');
const store = new ArchiveStore(dataDir);

const TOOLS = [
  {
    name: 'list_archived_chats',
    description: 'List browser LLM chats captured by ContextBridge.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Optional title/provider filter' },
        provider: { type: 'string', description: 'Optional provider name (chatgpt, claude, gemini)' },
      },
    },
  },
  {
    name: 'search_archived_chats',
    description: 'Full-text search across all turns and code blocks of archived browser chats.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword, symbol, or error message to search for' },
        limit: { type: 'number', description: 'Maximum matches to return (default 15)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_chat_turns',
    description: 'Fetch exact verbatim turns from an archived chat by conversation ID.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'Conversation ID from list_archived_chats' },
        startTurn: { type: 'number', description: '1-based start turn (default 1)' },
        endTurn: { type: 'number', description: '1-based inclusive end turn (default all)' },
      },
      required: ['conversationId'],
    },
  },
];

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function respondError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    respond(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'context-bridge-mcp', version: '1.0.0' },
    });
    return;
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'tools/list') {
    respond(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};

    if (name === 'list_archived_chats') {
      const items = await store.listConversations({ q: args.q, provider: args.provider });
      respond(id, {
        content: [{ type: 'text', text: JSON.stringify(items, null, 2) }],
      });
      return;
    }

    if (name === 'search_archived_chats') {
      const matches = await store.searchTurns(args.query, Number(args.limit || 15));
      respond(id, {
        content: [{ type: 'text', text: JSON.stringify(matches, null, 2) }],
      });
      return;
    }

    if (name === 'get_chat_turns') {
      const conv = await store.getConversation(args.conversationId);
      if (!conv) {
        respond(id, {
          isError: true,
          content: [{ type: 'text', text: `Conversation not found: ${args.conversationId}` }],
        });
        return;
      }
      const start = Math.max(1, Number(args.startTurn || 1));
      const end = Number(args.endTurn || conv.messages.length);
      const slice = conv.messages.filter((m) => m.index >= start && m.index <= end);
      const rendered = slice.map(formatTurnMarkdown).join('\n\n');
      respond(id, {
        content: [{ type: 'text', text: rendered || 'No turns in requested range.' }],
      });
      return;
    }

    respondError(id, -32601, `Unknown tool: ${name}`);
    return;
  }

  if (id !== undefined) {
    respondError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed);
    await handleRequest(msg);
  } catch (err) {
    process.stderr.write(`MCP parse/exec error: ${err?.message || err}\n`);
  }
});

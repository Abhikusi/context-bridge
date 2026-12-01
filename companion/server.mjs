import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCapsule,
  normalizeConversation,
  parseTranscriptInput,
} from '../extension/lib/capsule-engine.js';
import { ArchiveStore } from './store.mjs';
import { distillOlderTurns } from './distiller.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SHARED_CAPSULE_ENGINE = path.resolve(__dirname, '../extension/lib/capsule-engine.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req, maxBytes = 12 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new Error('Request payload exceeds maximum limit.');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

async function serveStaticFile(res, filePath) {
  try {
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

export function createCompanionServer(config = {}) {
  const dataDir = config.dataDir || path.resolve(__dirname, '../data');
  const store = new ArchiveStore(dataDir);
  const distillFn = config.distillFn || distillOlderTurns;

  const handleRequest = async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      // API Routes
      if (pathname === '/api/health' && req.method === 'GET') {
        const items = await store.readIndex();
        sendJson(res, 200, {
          ok: true,
          service: 'context-bridge-companion',
          archivedCount: items.length,
        });
        return;
      }

      if (pathname === '/api/conversations' && req.method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const provider = url.searchParams.get('provider') || '';
        const items = await store.listConversations({ q, provider });
        sendJson(res, 200, { items });
        return;
      }

      if (pathname === '/api/conversations' && req.method === 'POST') {
        const body = await readJsonBody(req);
        let conv;
        if (body.rawText) {
          conv = parseTranscriptInput(body.rawText, body.meta || {});
        } else if (body.conversation) {
          conv = normalizeConversation(body.conversation);
        } else {
          sendJson(res, 400, { error: 'Provide either conversation or rawText.' });
          return;
        }

        if (conv.messages.length === 0) {
          sendJson(res, 400, { error: 'Conversation has no messages.' });
          return;
        }

        const capsule = buildCapsule(conv, body.options || {});
        const saved = await store.saveConversation(conv, capsule.stats);
        sendJson(res, 201, { conversation: saved, capsule });
        return;
      }

      if (pathname.startsWith('/api/conversations/') && req.method === 'GET') {
        const id = decodeURIComponent(pathname.slice('/api/conversations/'.length));
        const conv = await store.getConversation(id);
        if (!conv) {
          sendJson(res, 404, { error: 'Conversation not found.' });
          return;
        }
        sendJson(res, 200, { conversation: conv });
        return;
      }

      if (pathname.startsWith('/api/conversations/') && req.method === 'DELETE') {
        const id = decodeURIComponent(pathname.slice('/api/conversations/'.length));
        const deleted = await store.deleteConversation(id);
        sendJson(res, deleted ? 200 : 404, { ok: deleted });
        return;
      }

      if (pathname === '/api/capsule/build' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const options = body.options || {};
        let conv = body.conversation ? normalizeConversation(body.conversation) : null;
        if (!conv && body.conversationId) {
          conv = await store.getConversation(body.conversationId);
        }
        if (!conv || conv.messages.length === 0) {
          sendJson(res, 400, { error: 'Valid conversation or conversationId is required.' });
          return;
        }

        let distilledSummary = '';
        if (options.useAiDistill) {
          const settings = await store.getSettings();
          distilledSummary = await distillFn(conv, settings, Number(options.recentTurns ?? 6));
        }

        const capsule = buildCapsule(conv, { ...options, distilledSummary });
        await store.saveConversation(conv, capsule.stats);
        sendJson(res, 200, { capsule, conversation: conv });
        return;
      }

      if (pathname === '/api/search' && req.method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const limit = Number(url.searchParams.get('limit') || 25);
        const matches = await store.searchTurns(q, limit);
        sendJson(res, 200, { matches });
        return;
      }

      if (pathname === '/api/settings' && req.method === 'GET') {
        const settings = await store.getSettings();
        sendJson(res, 200, {
          llmProvider: settings.llmProvider || 'openai',
          model: settings.model || '',
          hasApiKey: Boolean(settings.apiKey),
          maskedKey: settings.apiKey
            ? `${settings.apiKey.slice(0, 4)}...${settings.apiKey.slice(-4)}`
            : '',
        });
        return;
      }

      if (pathname === '/api/settings' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const updated = await store.saveSettings(body);
        sendJson(res, 200, {
          ok: true,
          llmProvider: updated.llmProvider,
          model: updated.model,
          hasApiKey: Boolean(updated.apiKey),
        });
        return;
      }

      // Shared capsule engine for browser dashboard
      if (pathname === '/shared/capsule-engine.js' && req.method === 'GET') {
        await serveStaticFile(res, SHARED_CAPSULE_ENGINE);
        return;
      }

      // Static Dashboard files
      if (req.method === 'GET') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, relPath);
        if (!resolved.startsWith(PUBLIC_DIR)) {
          sendJson(res, 403, { error: 'Forbidden' });
          return;
        }
        await serveStaticFile(res, resolved);
        return;
      }

      sendJson(res, 404, { error: 'Endpoint not found' });
    } catch (err) {
      sendJson(res, 500, { error: err?.message || 'Internal server error' });
    }
  };

  const server = http.createServer(handleRequest);
  return { server, store, handleRequest };
}

// Start directly when executed via `node companion/server.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4789);
  const host = process.env.HOST || '127.0.0.1';
  const { server } = createCompanionServer();
  server.listen(port, host, () => {
    console.log(`ContextBridge Companion running at http://${host}:${port}`);
  });
}

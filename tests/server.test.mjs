import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createCompanionServer } from '../companion/server.mjs';

async function invoke(handleRequest, method, reqPath, body = null) {
  const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  const req = Readable.from(payload ? [payload] : []);
  req.method = method;
  req.url = reqPath;

  let statusCode = 200;
  let headers = {};
  const chunks = [];

  await new Promise((resolve, reject) => {
    const res = {
      writeHead(status, hdrs = {}) {
        statusCode = status;
        headers = hdrs;
      },
      end(data) {
        if (data !== undefined && data !== null) {
          chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
        }
        resolve();
      },
    };
    Promise.resolve(handleRequest(req, res)).catch(reject);
  });

  const text = Buffer.concat(chunks).toString('utf8');
  return {
    status: statusCode,
    headers,
    text,
    json() {
      return JSON.parse(text);
    },
  };
}

test('Companion Server API handles conversation import, capsule build, search, and static assets', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cb-srv-'));
  const { handleRequest } = createCompanionServer({
    dataDir: tmpDir,
    distillFn: async () => '- Distilled Goal: Test API\n- Decision: Keep JSON clean',
  });

  try {
    const healthRes = await invoke(handleRequest, 'GET', '/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json().ok, true);

    const createRes = await invoke(handleRequest, 'POST', '/api/conversations', {
      rawText: 'User: Build a rate limiter.\nAssistant: Use token bucket in Redis.',
      meta: { title: 'Rate Limiter', provider: 'chatgpt' },
    });
    assert.equal(createRes.status, 201);
    const created = createRes.json();
    const convId = created.conversation.id;
    assert.equal(created.conversation.messages.length, 2);

    const searchRes = await invoke(handleRequest, 'GET', '/api/search?q=token%20bucket');
    const searchData = searchRes.json();
    assert.equal(searchData.matches.length, 1);
    assert.equal(searchData.matches[0].conversationId, convId);

    const buildRes = await invoke(handleRequest, 'POST', '/api/capsule/build', {
      conversation: {
        id: convId,
        title: 'Rate Limiter',
        provider: 'chatgpt',
        messages: Array.from({ length: 12 }, (_, idx) => ({
          role: idx % 2 === 0 ? 'user' : 'assistant',
          content: `Turn ${idx + 1}: ` + 'rate limiter details '.repeat(60),
        })),
      },
      options: { mode: 'smart', maxChars: 5000, recentTurns: 2, useAiDistill: true },
    });
    assert.equal(buildRes.status, 200);
    assert.match(buildRes.json().capsule.prompt, /Distilled Goal: Test API/);

    const sharedRes = await invoke(handleRequest, 'GET', '/shared/capsule-engine.js');
    assert.equal(sharedRes.status, 200);
    assert.match(sharedRes.text, /export function buildCapsule/);

    const htmlRes = await invoke(handleRequest, 'GET', '/');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.text, /ContextBridge Companion/);

    const delRes = await invoke(handleRequest, 'DELETE', `/api/conversations/${encodeURIComponent(convId)}`);
    assert.equal(delRes.status, 200);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

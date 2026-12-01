import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPSULE_MODES,
  buildCapsule,
  extractArtifacts,
  extractSignals,
  parseTranscriptInput,
} from '../extension/lib/capsule-engine.js';

test('parseTranscriptInput parses User/Assistant turns without splitting inside code fences', () => {
  const input = `
User: Build an auth middleware in Node.
Assistant: Here is the example:
\`\`\`js
// User: inside code fence should not split turn
export function auth() { return true; }
\`\`\`
User: Must use JWT and never store secrets in client storage.
`;

  const conv = parseTranscriptInput(input, { provider: 'chatgpt', title: 'Auth Middleware' });
  assert.equal(conv.provider, 'chatgpt');
  assert.equal(conv.title, 'Auth Middleware');
  assert.equal(conv.messages.length, 3);
  assert.equal(conv.messages[0].role, 'user');
  assert.equal(conv.messages[1].role, 'assistant');
  assert.match(conv.messages[1].content, /\/\/ User: inside code fence/);
  assert.equal(conv.messages[2].role, 'user');
});

test('parseTranscriptInput parses ChatGPT and Claude JSON export formats', () => {
  const chatgptExport = JSON.stringify({
    title: 'SQL Optimization',
    mapping: {
      n1: { message: { author: { role: 'user' }, create_time: 1700000001, content: { parts: ['Optimize this query'] } } },
      n2: { message: { author: { role: 'assistant' }, create_time: 1700000002, content: { parts: ['Add an index on user_id'] } } },
    },
  });
  const c1 = parseTranscriptInput(chatgptExport);
  assert.equal(c1.provider, 'chatgpt');
  assert.equal(c1.title, 'SQL Optimization');
  assert.equal(c1.messages.length, 2);

  const claudeExport = JSON.stringify({
    name: 'Rust Borrow Checker',
    chat_messages: [
      { sender: 'human', text: 'Why does this borrow fail?' },
      { sender: 'assistant', text: 'Because a mutable borrow overlaps an immutable one.' },
    ],
  });
  const c2 = parseTranscriptInput(claudeExport);
  assert.equal(c2.provider, 'claude');
  assert.equal(c2.title, 'Rust Borrow Checker');
  assert.equal(c2.messages.length, 2);
});

test('extractArtifacts preserves code blocks verbatim and deduplicates identical snippets', () => {
  const snippet = '```ts\nconst port = 4789;\n```';
  const messages = [
    { index: 1, role: 'user', content: `Check src/server.ts\n${snippet}` },
    { index: 2, role: 'assistant', content: `Updated src/server.ts and https://example.com/docs\n${snippet}` },
  ];

  const artifacts = extractArtifacts(messages);
  assert.equal(artifacts.codeBlocks.length, 1);
  assert.deepEqual(artifacts.codeBlocks[0].turns, [1, 2]);
  assert.equal(artifacts.codeBlocks[0].lang, 'ts');
  assert.equal(artifacts.codeBlocks[0].code, 'const port = 4789;');
  assert.ok(artifacts.filePaths.includes('src/server.ts'));
  assert.ok(artifacts.urls.includes('https://example.com/docs'));
});

test('extractSignals captures primary goal and constraints', () => {
  const messages = [
    { index: 1, role: 'user', content: 'Build a lossless LLM handoff app.' },
    { index: 2, role: 'assistant', content: 'We will use ES modules.' },
    { index: 3, role: 'user', content: 'Important: never paraphrase code blocks and always preserve file paths.' },
  ];

  const signals = extractSignals(messages);
  assert.equal(signals.primaryGoal, 'Build a lossless LLM handoff app.');
  assert.ok(signals.constraints.some((c) => c.includes('never paraphrase code blocks')));
});

test('buildCapsule keeps short chats verbatim in smart mode and preserves older artifacts when compressed', () => {
  const shortConv = {
    title: 'Short Chat',
    provider: 'claude',
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi! Ready to help.' },
    ],
  };
  const shortCapsule = buildCapsule(shortConv, { mode: CAPSULE_MODES.SMART, maxChars: 12000 });
  assert.match(shortCapsule.prompt, /Complete Verbatim Conversation/);
  assert.match(shortCapsule.prompt, /Hi! Ready to help\./);

  // Build a long conversation exceeding maxChars
  const longMessages = [
    {
      role: 'user',
      content: 'Design a payments ledger. Must use idempotency keys.\n```sql\nCREATE TABLE ledger (id TEXT PRIMARY KEY);\n```',
    },
  ];
  for (let i = 0; i < 16; i++) {
    longMessages.push({
      role: 'assistant',
      content: `Step ${i} detailed explanation: ` + 'context '.repeat(90),
    });
    longMessages.push({
      role: 'user',
      content: `Follow-up ${i}: proceed to next check.`,
    });
  }

  const longCapsule = buildCapsule(
    { title: 'Payments Ledger', provider: 'chatgpt', messages: longMessages },
    { mode: CAPSULE_MODES.SMART, maxChars: 6000, recentTurns: 2 }
  );

  assert.match(longCapsule.prompt, /CREATE TABLE ledger/);
  assert.match(longCapsule.prompt, /idempotency keys/i);
  assert.match(longCapsule.prompt, /Recent Verbatim Turns/);
});

test('buildCapsule chunked mode splits oversized conversations cleanly', () => {
  const messages = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `Turn ${i + 1}: ` + 'alpha beta gamma '.repeat(120),
  }));

  const capsule = buildCapsule(
    { title: 'Huge Thread', provider: 'gemini', messages },
    { mode: CAPSULE_MODES.CHUNKED, maxChunkChars: 4500 }
  );

  assert.ok(capsule.chunks.length >= 3);
  assert.match(capsule.chunks[0], /READY FOR PART 2/);
  assert.match(capsule.chunks[capsule.chunks.length - 1], /ContextBridge Transfer Complete/);
});

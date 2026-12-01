import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { ArchiveStore } from '../companion/store.mjs';

test('ArchiveStore saves, retrieves, searches turns, and deletes conversations', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cb-store-'));
  try {
    const store = new ArchiveStore(tmpDir);

    const saved = await store.saveConversation(
      {
        id: 'conv-1',
        title: 'Docker Compose Setup',
        provider: 'claude',
        messages: [
          { role: 'user', content: 'How do I configure Redis healthchecks?' },
          { role: 'assistant', content: 'Use `redis-cli ping` in the healthcheck block.' },
        ],
      },
      { rawTokens: 42, codeBlockCount: 0 }
    );

    assert.equal(saved.id, 'conv-1');

    const loaded = await store.getConversation('conv-1');
    assert.equal(loaded.title, 'Docker Compose Setup');
    assert.equal(loaded.messages.length, 2);

    const list = await store.listConversations({ provider: 'claude', q: 'Docker' });
    assert.equal(list.length, 1);

    const turnMatches = await store.searchTurns('redis-cli ping');
    assert.equal(turnMatches.length, 1);
    assert.equal(turnMatches[0].turnIndex, 2);

    await store.saveSettings({ llmProvider: 'gemini', model: 'gemini-2.0-flash', apiKey: 'secret-123' });
    const settings = await store.getSettings();
    assert.equal(settings.llmProvider, 'gemini');
    assert.equal(settings.apiKey, 'secret-123');

    // Keep existing key when __UNCHANGED__
    await store.saveSettings({ llmProvider: 'openai', apiKey: '__UNCHANGED__' });
    const afterSettings = await store.getSettings();
    assert.equal(afterSettings.llmProvider, 'openai');
    assert.equal(afterSettings.apiKey, 'secret-123');

    const deleted = await store.deleteConversation('conv-1');
    assert.equal(deleted, true);
    assert.equal(await store.getConversation('conv-1'), null);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeConversation } from '../extension/lib/capsule-engine.js';

export class ArchiveStore {
  /**
   * @param {string} dataDir
   */
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.convDir = path.join(dataDir, 'conversations');
    this.indexPath = path.join(dataDir, 'index.json');
    this.settingsPath = path.join(dataDir, 'settings.json');
  }

  async init() {
    await fs.mkdir(this.convDir, { recursive: true });
    try {
      await fs.access(this.indexPath);
    } catch {
      await fs.writeFile(this.indexPath, JSON.stringify({ items: [] }, null, 2), 'utf8');
    }
    try {
      await fs.access(this.settingsPath);
    } catch {
      await fs.writeFile(
        this.settingsPath,
        JSON.stringify({ llmProvider: 'openai', model: '', apiKey: '' }, null, 2),
        'utf8'
      );
    }
  }

  async readIndex() {
    await this.init();
    const raw = await fs.readFile(this.indexPath, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    return Array.isArray(parsed.items) ? parsed.items : [];
  }

  async writeIndex(items) {
    await this.init();
    await fs.writeFile(this.indexPath, JSON.stringify({ items }, null, 2), 'utf8');
  }

  /**
   * Persist a conversation verbatim and update the searchable index.
   * @param {object} rawConversation
   * @param {object} [capsuleStats]
   */
  async saveConversation(rawConversation, capsuleStats = {}) {
    await this.init();
    const conv = normalizeConversation(rawConversation);
    const safeId = conv.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    conv.id = safeId;

    const filePath = path.join(this.convDir, `${safeId}.json`);
    const record = {
      ...conv,
      updatedAt: new Date().toISOString(),
      stats: capsuleStats,
    };

    await fs.writeFile(filePath, JSON.stringify(record, null, 2), 'utf8');

    const previewText = conv.messages
      .slice(-2)
      .map((m) => m.content)
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 200);

    const items = await this.readIndex();
    const entry = {
      id: conv.id,
      title: conv.title,
      provider: conv.provider,
      url: conv.url,
      capturedAt: conv.capturedAt,
      updatedAt: record.updatedAt,
      turnCount: conv.messages.length,
      preview: previewText,
      rawTokens: capsuleStats.rawTokens || 0,
      codeBlockCount: capsuleStats.codeBlockCount || 0,
    };

    const next = [entry, ...items.filter((i) => i.id !== entry.id)];
    await this.writeIndex(next);

    return record;
  }

  async getConversation(id) {
    await this.init();
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filePath = path.join(this.convDir, `${safeId}.json`);
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async listConversations({ q = '', provider = '' } = {}) {
    const items = await this.readIndex();
    const query = String(q || '').trim().toLowerCase();
    const providerFilter = String(provider || '').trim().toLowerCase();

    return items.filter((item) => {
      if (providerFilter && providerFilter !== 'all' && item.provider !== providerFilter) {
        return false;
      }
      if (!query) return true;
      return (
        item.title.toLowerCase().includes(query) ||
        item.provider.toLowerCase().includes(query) ||
        (item.preview || '').toLowerCase().includes(query)
      );
    });
  }

  /**
   * Full-text search across every turn of every archived conversation.
   * @param {string} query
   * @param {number} [limit]
   */
  async searchTurns(query, limit = 20) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];

    const items = await this.readIndex();
    const matches = [];

    for (const item of items) {
      const conv = await this.getConversation(item.id);
      if (!conv) continue;
      for (const msg of conv.messages || []) {
        const idx = msg.content.toLowerCase().indexOf(q);
        if (idx !== -1) {
          const start = Math.max(0, idx - 90);
          const end = Math.min(msg.content.length, idx + q.length + 140);
          matches.push({
            conversationId: conv.id,
            title: conv.title,
            provider: conv.provider,
            turnIndex: msg.index,
            role: msg.role,
            snippet: msg.content.slice(start, end),
          });
          if (matches.length >= limit) return matches;
        }
      }
    }

    return matches;
  }

  async deleteConversation(id) {
    await this.init();
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filePath = path.join(this.convDir, `${safeId}.json`);
    await fs.rm(filePath, { force: true });
    const items = await this.readIndex();
    const next = items.filter((i) => i.id !== safeId);
    await this.writeIndex(next);
    return next.length !== items.length;
  }

  async getSettings() {
    await this.init();
    const raw = await fs.readFile(this.settingsPath, 'utf8');
    return JSON.parse(raw || '{}');
  }

  async saveSettings(partial) {
    const current = await this.getSettings();
    const updated = {
      ...current,
      llmProvider: partial.llmProvider ?? current.llmProvider ?? 'openai',
      model: partial.model ?? current.model ?? '',
      apiKey:
        partial.apiKey !== undefined && partial.apiKey !== '__UNCHANGED__'
          ? String(partial.apiKey).trim()
          : current.apiKey || '',
    };
    await fs.writeFile(this.settingsPath, JSON.stringify(updated, null, 2), 'utf8');
    return updated;
  }
}

/**
 * ContextBridge Capsule Engine
 * Shared ES module used by the Chrome MV3 extension, Companion Server, and tests.
 * Compiles captured LLM conversations into lossless continuation capsules.
 */

export const CAPSULE_MODES = {
  SMART: 'smart',
  VERBATIM: 'verbatim',
  CHUNKED: 'chunked',
};

const ROLE_ALIASES = new Map([
  ['user', 'user'],
  ['human', 'user'],
  ['you', 'user'],
  ['prompt', 'user'],
  ['assistant', 'assistant'],
  ['ai', 'assistant'],
  ['model', 'assistant'],
  ['chatgpt', 'assistant'],
  ['gpt', 'assistant'],
  ['claude', 'assistant'],
  ['gemini', 'assistant'],
  ['deepseek', 'assistant'],
  ['grok', 'assistant'],
  ['perplexity', 'assistant'],
  ['system', 'system'],
]);

const CONSTRAINT_PATTERN =
  /\b(must|should|need to|have to|never|always|do not|don't|avoid|instead of|prefer|constraint|requirement|only use|make sure|important:|keep|preserve|do not change|cannot|can't)\b/i;

const FILE_PATH_PATTERN =
  /(?:^|[\s(`'"])((?:\/|\.\.?\/|~\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,12})/g;

const URL_PATTERN = /\bhttps?:\/\/[^\s)>\]"'`]+/g;

/**
 * Estimate token count conservatively (~4 characters per token, adjusted for whitespace).
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (!text) return 0;
  const normalized = String(text);
  const byChars = Math.ceil(normalized.length / 4);
  const byWords = Math.ceil(normalized.trim().split(/\s+/).filter(Boolean).length * 1.35);
  return Math.max(byChars, byWords);
}

/**
 * Normalize role strings into 'user' | 'assistant' | 'system'.
 * @param {string} role
 * @returns {'user' | 'assistant' | 'system'}
 */
export function normalizeRole(role) {
  const key = String(role || 'user').trim().toLowerCase();
  return ROLE_ALIASES.get(key) || 'assistant';
}

/**
 * Create a stable conversation ID if none is provided.
 * @param {string} [seed]
 * @returns {string}
 */
export function createConversationId(seed = '') {
  const slug = String(seed || 'chat')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const random = Math.random().toString(36).slice(2, 8);
  return `${slug || 'chat'}-${Date.now().toString(36)}-${random}`;
}

/**
 * Normalize a raw conversation object into a canonical structure.
 * @param {object} raw
 * @returns {object}
 */
export function normalizeConversation(raw = {}) {
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
  const messages = rawMessages
    .map((m, idx) => ({
      index: idx + 1,
      role: normalizeRole(m.role),
      content: String(m.content || '').trim(),
      timestamp: m.timestamp || null,
    }))
    .filter((m) => m.content.length > 0)
    .map((m, idx) => ({ ...m, index: idx + 1 }));

  const title =
    String(raw.title || '').trim() ||
    deriveTitle(messages) ||
    'Untitled LLM Conversation';

  return {
    id: raw.id || createConversationId(title),
    title,
    provider: String(raw.provider || 'unknown').trim().toLowerCase(),
    url: String(raw.url || '').trim(),
    capturedAt: raw.capturedAt || new Date().toISOString(),
    messages,
  };
}

/**
 * Derive a short readable title from the first user prompt.
 * @param {Array<{role: string, content: string}>} messages
 * @returns {string}
 */
export function deriveTitle(messages) {
  const firstUser = messages.find((m) => m.role === 'user');
  if (!firstUser) return '';
  const firstLine = firstUser.content.split(/\r?\n/)[0].trim();
  if (firstLine.length <= 72) return firstLine;
  return `${firstLine.slice(0, 69).trim()}...`;
}

/**
 * Parse raw pasted transcript text or ChatGPT/Claude exported JSON into a normalized conversation.
 * @param {string} input
 * @param {object} [meta]
 * @returns {object}
 */
export function parseTranscriptInput(input, meta = {}) {
  const text = String(input || '').trim();
  if (!text) {
    return normalizeConversation({ ...meta, messages: [] });
  }

  // Try JSON import (ChatGPT export, Claude export, or ContextBridge format)
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      const fromJson = parseExportedJson(parsed, meta);
      if (fromJson.messages.length > 0) return fromJson;
    } catch {
      // Fall through to text transcript parsing
    }
  }

  // Match speaker headers like "User:", "**Assistant**:", "### ChatGPT", "[Human]"
  const headerRegex =
    /^(?:#{1,4}\s*)?(?:\*\*|__)?\[?(User|Human|You|Prompt|Assistant|AI|Model|ChatGPT|GPT|Claude|Gemini|DeepSeek|Grok|Perplexity|System)\]?(?:\*\*|__)?\s*[:\-]\s*(.*)$/i;

  const lines = text.split(/\r?\n/);
  const messages = [];
  let current = null;
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
    }

    if (!inFence) {
      const match = line.match(headerRegex);
      if (match) {
        if (current && current.content.trim()) {
          messages.push({
            role: current.role,
            content: current.content.trim(),
          });
        }
        current = {
          role: normalizeRole(match[1]),
          content: match[2] ? `${match[2]}\n` : '',
        };
        continue;
      }
    }

    if (!current) {
      current = { role: 'user', content: '' };
    }
    current.content += `${line}\n`;
  }

  if (current && current.content.trim()) {
    messages.push({
      role: current.role,
      content: current.content.trim(),
    });
  }

  return normalizeConversation({
    ...meta,
    messages,
  });
}

/**
 * Parse ChatGPT/Claude JSON exports or arrays of {role, content}.
 * @param {any} data
 * @param {object} meta
 * @returns {object}
 */
function parseExportedJson(data, meta) {
  if (Array.isArray(data)) {
    // Either array of messages or array of ChatGPT conversation objects
    if (data[0] && data[0].mapping) {
      return parseChatGptExportObject(data[0], meta);
    }
    if (data[0] && (data[0].content || data[0].text)) {
      return normalizeConversation({
        ...meta,
        messages: data.map((m) => ({
          role: m.role || m.sender || 'user',
          content: extractTextContent(m.content ?? m.text),
          timestamp: m.timestamp || m.created_at || null,
        })),
      });
    }
  }

  if (data && typeof data === 'object') {
    if (Array.isArray(data.messages)) {
      return normalizeConversation({
        ...meta,
        title: meta.title || data.title,
        provider: meta.provider || data.provider,
        url: meta.url || data.url,
        messages: data.messages.map((m) => ({
          role: m.role || m.sender || 'user',
          content: extractTextContent(m.content ?? m.text),
          timestamp: m.timestamp || m.created_at || null,
        })),
      });
    }
    if (data.mapping) {
      return parseChatGptExportObject(data, meta);
    }
    if (Array.isArray(data.chat_messages)) {
      // Claude export format
      return normalizeConversation({
        ...meta,
        title: meta.title || data.name,
        provider: meta.provider || 'claude',
        messages: data.chat_messages.map((m) => ({
          role: m.sender === 'human' ? 'user' : 'assistant',
          content: extractTextContent(m.text ?? m.content),
          timestamp: m.created_at || null,
        })),
      });
    }
  }

  return normalizeConversation({ ...meta, messages: [] });
}

function parseChatGptExportObject(conv, meta) {
  const mapping = conv.mapping || {};
  const nodes = Object.values(mapping)
    .filter((n) => n && n.message && n.message.content)
    .sort((a, b) => (a.message.create_time || 0) - (b.message.create_time || 0));

  const messages = [];
  for (const node of nodes) {
    const role = node.message.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = extractTextContent(node.message.content);
    if (text) {
      messages.push({
        role,
        content: text,
        timestamp: node.message.create_time
          ? new Date(node.message.create_time * 1000).toISOString()
          : null,
      });
    }
  }

  return normalizeConversation({
    ...meta,
    title: meta.title || conv.title,
    provider: meta.provider || 'chatgpt',
    messages,
  });
}

function extractTextContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('\n')
      .trim();
  }
  if (content && typeof content === 'object') {
    if (Array.isArray(content.parts)) {
      return extractTextContent(content.parts);
    }
    if (typeof content.text === 'string') return content.text.trim();
  }
  return '';
}

/**
 * Extract fenced code blocks, file paths, and URLs verbatim from conversation messages.
 * @param {Array<{index: number, role: string, content: string}>} messages
 * @returns {{ codeBlocks: Array, filePaths: string[], urls: string[] }}
 */
export function extractArtifacts(messages) {
  const codeMap = new Map();
  const filePaths = new Set();
  const urls = new Set();

  for (const msg of messages) {
    const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
    let match;
    while ((match = fenceRegex.exec(msg.content)) !== null) {
      const lang = (match[1] || 'text').trim();
      const code = match[2].trimEnd();
      if (!code.trim()) continue;
      const key = `${lang}::${code.trim()}`;
      if (codeMap.has(key)) {
        codeMap.get(key).turns.push(msg.index);
      } else {
        codeMap.set(key, {
          lang,
          code,
          turns: [msg.index],
          role: msg.role,
        });
      }
    }

    let pathMatch;
    while ((pathMatch = FILE_PATH_PATTERN.exec(msg.content)) !== null) {
      const candidate = pathMatch[1].replace(/[.,;:]+$/, '');
      if (!candidate.startsWith('//') && candidate.length <= 160) {
        filePaths.add(candidate);
      }
    }

    let urlMatch;
    while ((urlMatch = URL_PATTERN.exec(msg.content)) !== null) {
      urls.add(urlMatch[0].replace(/[.,;:]+$/, ''));
    }
  }

  return {
    codeBlocks: Array.from(codeMap.values()),
    filePaths: Array.from(filePaths),
    urls: Array.from(urls),
  };
}

/**
 * Extract primary goal, decisions/constraints, and active task state deterministically.
 * @param {Array<{index: number, role: string, content: string}>} messages
 * @returns {{ primaryGoal: string, constraints: string[], latestRequest: string }}
 */
export function extractSignals(messages) {
  const userMessages = messages.filter((m) => m.role === 'user');
  const firstUser = userMessages[0]?.content || '';
  const latestUser = userMessages[userMessages.length - 1]?.content || '';

  const primaryGoal = summarizeBlock(stripCodeFences(firstUser), 420);
  const latestRequest = summarizeBlock(stripCodeFences(latestUser), 420);

  const constraintSet = new Set();
  for (const msg of messages) {
    const clean = stripCodeFences(msg.content);
    const sentences = clean.split(/(?<=[.!?])\s+|\r?\n/);
    for (const rawSentence of sentences) {
      const s = rawSentence.replace(/^[-*•\d.)\s]+/, '').trim();
      if (s.length < 18 || s.length > 260) continue;
      if (CONSTRAINT_PATTERN.test(s)) {
        const prefix = msg.role === 'user' ? '[User] ' : '[Agreed] ';
        constraintSet.add(`${prefix}${s}`);
      }
    }
  }

  return {
    primaryGoal,
    constraints: Array.from(constraintSet).slice(0, 18),
    latestRequest,
  };
}

function stripCodeFences(text) {
  return String(text || '').replace(/```[\s\S]*?```/g, '[code block]');
}

function summarizeBlock(text, maxLen) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trim()}...`;
}

/**
 * Format a single turn cleanly in Markdown.
 * @param {{index: number, role: string, content: string}} msg
 * @returns {string}
 */
export function formatTurnMarkdown(msg) {
  const label = msg.role === 'user' ? 'User' : msg.role === 'system' ? 'System' : 'Assistant';
  return `### [Turn ${msg.index}] ${label}\n${msg.content}`;
}

/**
 * Build a continuation capsule from a normalized conversation.
 * @param {object} rawConversation
 * @param {object} [options]
 * @returns {{
 *   mode: string,
 *   prompt: string,
 *   chunks: string[],
 *   stats: object,
 *   artifacts: object,
 *   signals: object
 * }}
 */
export function buildCapsule(rawConversation, options = {}) {
  const conv = normalizeConversation(rawConversation);
  const mode = Object.values(CAPSULE_MODES).includes(options.mode)
    ? options.mode
    : CAPSULE_MODES.SMART;
  const recentTurnCount = Math.max(1, Number(options.recentTurns ?? 6));
  const maxChars = Math.max(4000, Number(options.maxChars ?? 36000));
  const maxChunkChars = Math.max(4000, Number(options.maxChunkChars ?? 22000));
  const distilledSummary = String(options.distilledSummary || '').trim();
  const followUpInstruction = String(options.followUpInstruction || '').trim();

  const artifacts = extractArtifacts(conv.messages);
  const signals = extractSignals(conv.messages);

  const rawTranscript = conv.messages.map(formatTurnMarkdown).join('\n\n');
  const rawTokens = estimateTokens(rawTranscript);

  let prompt = '';
  let chunks = [];

  if (mode === CAPSULE_MODES.VERBATIM) {
    prompt = buildVerbatimPrompt(conv, rawTranscript, followUpInstruction);
    chunks = [prompt];
  } else if (mode === CAPSULE_MODES.CHUNKED) {
    chunks = buildChunkedPrompts(conv, maxChunkChars, followUpInstruction);
    prompt = chunks[0] || '';
  } else {
    prompt = buildSmartCapsulePrompt(conv, {
      recentTurnCount,
      maxChars,
      artifacts,
      signals,
      distilledSummary,
      followUpInstruction,
    });
    chunks = [prompt];
  }

  return {
    mode,
    prompt,
    chunks,
    artifacts,
    signals,
    stats: {
      conversationId: conv.id,
      title: conv.title,
      provider: conv.provider,
      totalTurns: conv.messages.length,
      codeBlockCount: artifacts.codeBlocks.length,
      filePathCount: artifacts.filePaths.length,
      rawChars: rawTranscript.length,
      rawTokens,
      capsuleChars: prompt.length,
      capsuleTokens: estimateTokens(prompt),
      chunkCount: chunks.length,
    },
  };
}

function buildContinuationPreamble(conv, followUpInstruction) {
  const lines = [
    '# ContextBridge — Seamless Conversation Continuation',
    '',
    'You are continuing an ongoing conversation from another chat session without losing any context.',
    `- **Source LLM**: ${conv.provider}`,
    `- **Original Title**: ${conv.title}`,
    `- **Total Turns Captured**: ${conv.messages.length}`,
    conv.url ? `- **Source URL**: ${conv.url}` : null,
    `- **Captured At**: ${conv.capturedAt}`,
    '',
    '**Operating Instructions**:',
    '1. Treat all goals, decisions, constraints, code blocks, and recent turns below as established ground truth from our active session.',
    '2. Do NOT re-summarize or repeat the background back to me unless I ask.',
    followUpInstruction
      ? `3. **Immediate Next Task**: ${followUpInstruction}`
      : '3. Briefly confirm you have the context in 1-2 lines and ask how I would like to proceed—or directly continue if the last user turn has an unanswered request.',
  ].filter((l) => l !== null);

  return lines.join('\n');
}

function buildVerbatimPrompt(conv, rawTranscript, followUpInstruction) {
  return [
    buildContinuationPreamble(conv, followUpInstruction),
    '',
    '---',
    '## Full Verbatim Transcript',
    '',
    rawTranscript,
  ].join('\n');
}

function buildSmartCapsulePrompt(
  conv,
  { recentTurnCount, maxChars, artifacts, signals, distilledSummary, followUpInstruction }
) {
  const total = conv.messages.length;
  const splitIndex = Math.max(0, total - recentTurnCount);
  const olderMessages = conv.messages.slice(0, splitIndex);
  const recentMessages = conv.messages.slice(splitIndex);

  // If the entire conversation comfortably fits in maxChars, keep EVERY turn verbatim!
  const fullVerbatimBody = conv.messages.map(formatTurnMarkdown).join('\n\n');
  const header = buildContinuationPreamble(conv, followUpInstruction);

  if (header.length + fullVerbatimBody.length + 200 <= maxChars) {
    return [
      header,
      '',
      '---',
      '## Key Extracted Signals',
      signals.primaryGoal ? `- **Primary Goal**: ${signals.primaryGoal}` : null,
      artifacts.filePaths.length
        ? `- **Referenced Files**: ${artifacts.filePaths.map((p) => `\`${p}\``).join(', ')}`
        : null,
      '',
      '---',
      '## Complete Verbatim Conversation (Fits Within Budget)',
      '',
      fullVerbatimBody,
    ]
      .filter((l) => l !== null)
      .join('\n');
  }

  // Otherwise build a high-density lossless capsule:
  // 1) Preamble & Goals/Constraints
  // 2) Optional AI-distilled summary
  // 3) Verbatim Code & Artifact Vault (from older turns so no exact technical details are lost)
  // 4) Compact Turn-by-Turn Digest of older turns
  // 5) Full Verbatim Recent Window
  const sections = [header, '', '---', '## 1. Goal, Decisions & Constraints'];

  if (signals.primaryGoal) {
    sections.push(`- **Primary Goal**: ${signals.primaryGoal}`);
  }
  if (signals.latestRequest && signals.latestRequest !== signals.primaryGoal) {
    sections.push(`- **Latest User Focus**: ${signals.latestRequest}`);
  }
  if (signals.constraints.length > 0) {
    sections.push('', '**Captured Decisions & Constraints**:');
    for (const c of signals.constraints) {
      sections.push(`- ${c}`);
    }
  }
  if (artifacts.filePaths.length > 0) {
    sections.push('', `**Referenced File Paths**: ${artifacts.filePaths.map((p) => `\`${p}\``).join(', ')}`);
  }
  if (artifacts.urls.length > 0) {
    sections.push(`**Referenced URLs**: ${artifacts.urls.slice(0, 10).join(', ')}`);
  }

  if (distilledSummary) {
    sections.push('', '---', '## 2. Distilled Technical State', '', distilledSummary);
  }

  const recentSection = [
    '---',
    `## Recent Verbatim Turns (Turns ${splitIndex + 1}–${total})`,
    '',
    recentMessages.map(formatTurnMarkdown).join('\n\n'),
  ].join('\n');

  const olderDigestLines = olderMessages.map((m) => {
    const role = m.role === 'user' ? 'User' : 'Assistant';
    const preview = summarizeBlock(stripCodeFences(m.content), 180);
    return `- **[Turn ${m.index} · ${role}]**: ${preview}`;
  });

  const olderDigestSection =
    olderDigestLines.length > 0
      ? ['---', `## Earlier Turn Timeline (Turns 1–${splitIndex})`, '', ...olderDigestLines].join('\n')
      : '';

  // Include verbatim code blocks that appeared in older turns (since recent turns are already verbatim)
  const olderCodeBlocks = artifacts.codeBlocks.filter((b) => b.turns.some((t) => t <= splitIndex));

  const fixedBaseLength =
    sections.join('\n').length + recentSection.length + olderDigestSection.length + 300;
  let remainingBudget = Math.max(1500, maxChars - fixedBaseLength);

  const artifactLines = [];
  if (olderCodeBlocks.length > 0) {
    artifactLines.push('---', '## Verbatim Technical Artifacts (From Earlier Turns)', '');
    // Prefer newest older code blocks first if budget is tight, then restore chronological order
    const selected = [];
    for (let i = olderCodeBlocks.length - 1; i >= 0; i--) {
      const block = olderCodeBlocks[i];
      const rendered = [
        `### Artifact from Turn(s) ${block.turns.join(', ')} (${block.role})`,
        `\`\`\`${block.lang}`,
        block.code,
        '```',
        '',
      ].join('\n');
      if (rendered.length <= remainingBudget) {
        selected.unshift(rendered);
        remainingBudget -= rendered.length;
      }
    }
    if (selected.length < olderCodeBlocks.length) {
      artifactLines.push(
        `> Note: ${olderCodeBlocks.length - selected.length} older code block(s) omitted due to character budget; full raw archive is saved locally in ContextBridge.`,
        ''
      );
    }
    artifactLines.push(...selected);
  }

  return [
    sections.join('\n'),
    artifactLines.join('\n'),
    olderDigestSection,
    recentSection,
  ]
    .filter((s) => s && s.trim().length > 0)
    .join('\n\n');
}

function buildChunkedPrompts(conv, maxChunkChars, followUpInstruction) {
  const headerOverhead = 550;
  const bodyLimit = Math.max(2000, maxChunkChars - headerOverhead);
  const turnStrings = conv.messages.map(formatTurnMarkdown);

  const rawChunks = [];
  let current = '';

  for (const turn of turnStrings) {
    if (turn.length > bodyLimit) {
      if (current.trim()) {
        rawChunks.push(current.trim());
        current = '';
      }
      const subParts = splitLargeText(turn, bodyLimit);
      rawChunks.push(...subParts);
      continue;
    }

    const candidate = current ? `${current}\n\n${turn}` : turn;
    if (candidate.length > bodyLimit) {
      rawChunks.push(current.trim());
      current = turn;
    } else {
      current = candidate;
    }
  }

  if (current.trim()) {
    rawChunks.push(current.trim());
  }

  const totalParts = rawChunks.length || 1;
  return rawChunks.map((body, idx) => {
    const partNum = idx + 1;
    const isFirst = partNum === 1;
    const isLast = partNum === totalParts;

    const intro = isFirst
      ? `${buildContinuationPreamble(conv, followUpInstruction)}\n\n`
      : '';

    const footer = isLast
      ? `\n\n---\n**[ContextBridge Transfer Complete: Part ${partNum}/${totalParts}]** You now have the full verbatim conversation. ${
          followUpInstruction
            ? `Proceed with: ${followUpInstruction}`
            : 'Confirm readiness in 1-2 lines and continue.'
        }`
      : `\n\n---\n**[ContextBridge Transfer: Part ${partNum}/${totalParts}]** More parts follow. Reply ONLY with \`READY FOR PART ${
          partNum + 1
        }\` and wait before answering.`;

    return `${intro}## Verbatim History — Part ${partNum}/${totalParts}\n\n${body}${footer}`;
  });
}

function splitLargeText(text, maxLen) {
  const parts = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + maxLen, text.length);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      if (nl > offset + Math.floor(maxLen * 0.5)) {
        end = nl;
      }
    }
    parts.push(text.slice(offset, end).trim());
    offset = end;
  }
  return parts.filter(Boolean);
}

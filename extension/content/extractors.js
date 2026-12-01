/**
 * ContextBridge DOM Conversation Extractors
 * Runs inside LLM web pages (and can also be imported in Node tests with a mock DOM).
 */
(function (rootScope) {
  'use strict';

  const UI_CHROME_SELECTORS = [
    'button',
    '[role="button"]',
    'svg',
    '[data-testid="copy-turn-action-button"]',
    '[data-testid="good-response-turn-action-button"]',
    '[data-testid="bad-response-turn-action-button"]',
    '.sr-only',
  ];

  function detectProvider(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) return 'chatgpt';
    if (host.includes('claude.ai')) return 'claude';
    if (host.includes('gemini.google.com')) return 'gemini';
    if (host.includes('aistudio.google.com')) return 'aistudio';
    if (host.includes('deepseek.com')) return 'deepseek';
    if (host.includes('perplexity.ai')) return 'perplexity';
    if (host.includes('grok.com') || host.includes('x.com')) return 'grok';
    if (host.includes('copilot.microsoft.com')) return 'copilot';
    if (host.includes('poe.com')) return 'poe';
    if (host.includes('chat.mistral.ai')) return 'mistral';
    if (host.includes('qwen')) return 'qwen';
    return 'universal';
  }

  /**
   * Query across both light DOM and open Shadow DOM trees.
   * Works with real browser DOM and lightweight mock DOM objects.
   */
  function querySelectorAllDeep(root, selector) {
    if (!root || !root.querySelectorAll) return [];
    const results = [];
    const seen = new Set();

    const addAll = (container) => {
      if (!container || !container.querySelectorAll) return;
      let list = [];
      try {
        list = Array.from(container.querySelectorAll(selector));
      } catch {
        list = [];
      }
      for (const el of list) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    };

    addAll(root);

    // Walk elements for shadowRoot if present (only in real DOM or mocks with shadowRoot)
    const walkShadow = (node) => {
      if (!node) return;
      if (node.shadowRoot) {
        addAll(node.shadowRoot);
        walkShadow(node.shadowRoot);
      }
      const children = node.children || node.childNodes || [];
      for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (ch && ch.nodeType === 1) {
          walkShadow(ch);
        }
      }
    };

    if (root.querySelectorAll) {
      walkShadow(root.documentElement || root);
    }

    return results;
  }

  function isHiddenElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden === true) return true;
    if (el.getAttribute) {
      if (el.getAttribute('aria-hidden') === 'true') return true;
      if (el.getAttribute('inert') !== null) return true;
    }
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) {
      return true;
    }
    if (typeof rootScope.getComputedStyle === 'function' && typeof rootScope.Element === 'function' && el instanceof rootScope.Element) {
      try {
        const cs = rootScope.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
      } catch {
        // Ignore cross-origin or detached style errors
      }
    }
    return false;
  }

  function isIgnoredUiElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'button' || tag === 'svg' || tag === 'style' || tag === 'script' || tag === 'nav') {
      return true;
    }
    const role = el.getAttribute && el.getAttribute('role');
    if (role === 'button' || role === 'tooltip') return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/\bsr-only\b/.test(cls)) return true;
    if (isHiddenElement(el)) return true;
    return false;
  }

  function detectCodeLanguage(preEl, codeEl) {
    const candidates = [codeEl, preEl].filter(Boolean);
    for (const node of candidates) {
      const cls = typeof node.className === 'string' ? node.className : '';
      const langMatch = cls.match(/(?:language-|lang-)([a-zA-Z0-9_+-]+)/);
      if (langMatch) return langMatch[1];
      const dataLang = node.getAttribute && node.getAttribute('data-language');
      if (dataLang) return dataLang.trim();
    }

    if (preEl && preEl.querySelector) {
      const header = preEl.querySelector('div > span, .code-header, [class*="language"]');
      if (header && header.textContent) {
        const label = header.textContent.trim().toLowerCase();
        if (/^[a-z0-9_+-]{1,20}$/.test(label) && label !== 'copy' && label !== 'code') {
          return label;
        }
      }
    }
    return '';
  }

  function getRenderChildren(node) {
    if (node.shadowRoot && (!node.childNodes || node.childNodes.length === 0)) {
      return node.shadowRoot.childNodes || [];
    }
    if (node.shadowRoot && node.childNodes && node.childNodes.length > 0) {
      return [...Array.from(node.childNodes), ...Array.from(node.shadowRoot.childNodes || [])];
    }
    return node.childNodes || [];
  }

  function extractTextOnly(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    if (isIgnoredUiElement(node)) return '';
    let out = '';
    const children = getRenderChildren(node);
    for (let i = 0; i < children.length; i++) {
      out += extractTextOnly(children[i]);
    }
    return out;
  }

  function htmlToMarkdown(node, listDepth = 0) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== 1) return '';
    if (isIgnoredUiElement(node)) return '';

    const tag = (node.tagName || '').toLowerCase();

    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n---\n\n';

    if (tag === 'pre') {
      const codeEl = node.querySelector ? node.querySelector('code') : null;
      const lang = detectCodeLanguage(node, codeEl);
      const rawCode = extractTextOnly(codeEl || node).replace(/^\n+|\n+$/g, '');
      return `\n\`\`\`${lang}\n${rawCode}\n\`\`\`\n\n`;
    }

    if (tag === 'code') {
      const text = extractTextOnly(node).replace(/\n+/g, ' ').trim();
      return text ? `\`${text}\`` : '';
    }

    const childMd = () => {
      let buf = '';
      const children = getRenderChildren(node);
      for (let i = 0; i < children.length; i++) {
        buf += htmlToMarkdown(children[i], listDepth);
      }
      return buf;
    };

    if (/^h[1-6]$/.test(tag)) {
      const level = '#'.repeat(Number(tag[1]));
      const text = childMd().trim();
      return text ? `\n${level} ${text}\n\n` : '';
    }

    if (tag === 'p') {
      const text = childMd().trim();
      return text ? `${text}\n\n` : '';
    }

    if (tag === 'blockquote') {
      const text = childMd().trim();
      if (!text) return '';
      const quoted = text
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
      return `\n${quoted}\n\n`;
    }

    if (tag === 'strong' || tag === 'b') {
      const text = childMd().trim();
      return text ? `**${text}**` : '';
    }

    if (tag === 'em' || tag === 'i') {
      const text = childMd().trim();
      return text ? `*${text}*` : '';
    }

    if (tag === 'a') {
      const text = childMd().trim();
      const href = node.getAttribute && node.getAttribute('href');
      if (!text) return '';
      return href ? `[${text}](${href})` : text;
    }

    if (tag === 'ul' || tag === 'ol') {
      let items = '';
      let counter = 1;
      const children = getRenderChildren(node);
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.nodeType === 1 && (child.tagName || '').toLowerCase() === 'li') {
          const indent = '  '.repeat(listDepth);
          const prefix = tag === 'ol' ? `${counter++}. ` : '- ';
          let liContent = '';
          const liChildren = getRenderChildren(child);
          for (let j = 0; j < liChildren.length; j++) {
            liContent += htmlToMarkdown(liChildren[j], listDepth + 1);
          }
          const cleaned = liContent.replace(/^\n+|\n+$/g, '').replace(/\n\n+/g, '\n');
          if (cleaned) {
            items += `${indent}${prefix}${cleaned}\n`;
          }
        }
      }
      return items ? `\n${items}\n` : '';
    }

    if (tag === 'table') {
      const rows = node.querySelectorAll ? Array.from(node.querySelectorAll('tr')) : [];
      if (rows.length === 0) return childMd();
      const matrix = rows.map((tr) => {
        const cells = tr.querySelectorAll ? Array.from(tr.querySelectorAll('th, td')) : [];
        return cells.map((c) => extractTextOnly(c).replace(/\s+/g, ' ').trim());
      });
      const colCount = Math.max(...matrix.map((r) => r.length), 0);
      if (colCount === 0) return '';
      const padRow = (r) =>
        `| ${Array.from({ length: colCount }, (_, idx) => r[idx] || '').join(' | ')} |`;
      const header = padRow(matrix[0]);
      const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const body = matrix.slice(1).map(padRow);
      return `\n${[header, sep, ...body].join('\n')}\n\n`;
    }

    return childMd();
  }

  function cleanMarkdown(md) {
    return String(md || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function hasHiddenAncestor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (isHiddenElement(cur)) return true;
      cur = cur.parentElement || cur.parentNode;
    }
    return false;
  }

  function extractContent(el) {
    if (!el || hasHiddenAncestor(el)) return '';
    const md = cleanMarkdown(htmlToMarkdown(el));
    if (md) return md;
    return cleanMarkdown(el.innerText || el.textContent || '');
  }

  function topLevelNodes(nodes) {
    return nodes.filter(
      (n) =>
        !hasHiddenAncestor(n) &&
        !nodes.some((other) => other !== n && other.contains && other.contains(n))
    );
  }

  function deduplicateSequential(messages) {
    const out = [];
    for (const m of messages) {
      if (!m.content) continue;
      const prev = out[out.length - 1];
      if (prev && prev.role === m.role && prev.content === m.content) continue;
      out.push(m);
    }
    return out;
  }

  function extractChatGpt(doc) {
    const roleNodes = querySelectorAllDeep(doc, '[data-message-author-role]');
    if (roleNodes.length > 0) {
      const msgs = roleNodes
        .map((node) => {
          const authorRole = (node.getAttribute('data-message-author-role') || '').toLowerCase();
          if (authorRole === 'system' || authorRole === 'tool') return null;
          const role = authorRole === 'user' ? 'user' : 'assistant';
          const preferred = node.querySelector && node.querySelector('.markdown, .whitespace-pre-wrap');
          const content = (preferred && extractContent(preferred)) || extractContent(node);
          return { role, content };
        })
        .filter((m) => m && m.content);
      if (msgs.length > 0) return msgs;
    }

    const turns = querySelectorAllDeep(
      doc,
      'article[data-testid^="conversation-turn-"], [data-testid^="conversation-turn-"]'
    );
    const topTurns = topLevelNodes(turns);
    if (topTurns.length > 0) {
      const msgs = topTurns
        .map((turn, idx) => {
          const testId = (turn.getAttribute('data-testid') || '').toLowerCase();
          const roleAttr = turn.getAttribute('data-turn') || '';
          const role =
            roleAttr === 'user' || testId.includes('user')
              ? 'user'
              : roleAttr === 'assistant'
                ? 'assistant'
                : idx % 2 === 0
                  ? 'user'
                  : 'assistant';
          return { role, content: extractContent(turn) };
        })
        .filter((m) => m.content);
      if (msgs.length > 0) return msgs;
    }

    return extractUniversal(doc);
  }

  function extractClaude(doc) {
    const nodes = querySelectorAllDeep(
      doc,
      [
        '[data-testid="user-message"]',
        '.font-user-message',
        '.font-claude-response',
        '.font-claude-message',
        '.standard-markdown',
        '.progressive-markdown',
        '[data-is-streaming]',
      ].join(', ')
    );

    const topNodes = topLevelNodes(nodes);
    if (topNodes.length > 0) {
      const msgs = topNodes
        .map((node) => {
          const cls = typeof node.className === 'string' ? node.className : '';
          const isUser =
            node.getAttribute('data-testid') === 'user-message' ||
            cls.includes('font-user-message') ||
            Boolean(node.closest && node.closest('[data-testid="user-message"]'));
          return {
            role: isUser ? 'user' : 'assistant',
            content: extractContent(node),
          };
        })
        .filter((m) => m.content);
      if (msgs.length > 0) return msgs;
    }

    return extractUniversal(doc);
  }

  function extractGemini(doc) {
    const nodes = querySelectorAllDeep(
      doc,
      [
        'user-query',
        'model-response',
        '.user-query-container',
        '.user-query-bubble-with-background',
        '.response-container-content',
        '.model-response-text',
      ].join(', ')
    );
    const topNodes = topLevelNodes(nodes);

    if (topNodes.length > 0) {
      const msgs = topNodes
        .map((node) => {
          const tag = (node.tagName || '').toLowerCase();
          const cls = typeof node.className === 'string' ? node.className : '';
          const isUser = tag === 'user-query' || cls.includes('user-query');
          const preferred =
            node.querySelector &&
            node.querySelector('.query-text, message-content, .markdown-main-panel, .markdown');
          const content = (preferred && extractContent(preferred)) || extractContent(node);
          return {
            role: isUser ? 'user' : 'assistant',
            content,
          };
        })
        .filter((m) => m.content);
      if (msgs.length > 0) return msgs;
    }

    return extractUniversal(doc);
  }

  function extractAiStudio(doc) {
    const turns = querySelectorAllDeep(
      doc,
      'ms-chat-turn, [data-turn-role], .chat-turn-container'
    );
    const topTurns = topLevelNodes(turns);
    if (topTurns.length > 0) {
      const msgs = topTurns
        .map((turn, idx) => {
          const attr = (turn.getAttribute('data-turn-role') || '').toLowerCase();
          const cls = typeof turn.className === 'string' ? turn.className.toLowerCase() : '';
          const isUser = attr === 'user' || cls.includes('user') || (!attr && idx % 2 === 0);
          return {
            role: isUser ? 'user' : 'assistant',
            content: extractContent(turn),
          };
        })
        .filter((m) => m.content);
      if (msgs.length > 0) return msgs;
    }
    return extractUniversal(doc);
  }

  function extractDeepSeek(doc) {
    const nodes = querySelectorAllDeep(doc, '.ds-message, [data-role], .fbb737a4, .f9bf7997');
    const topNodes = topLevelNodes(nodes);
    if (topNodes.length > 0) {
      const msgs = topNodes
        .map((node, idx) => {
          const roleAttr = (node.getAttribute('data-role') || '').toLowerCase();
          const hasMarkdown = node.querySelector && node.querySelector('.ds-markdown');
          const isUser = roleAttr === 'user' || (!hasMarkdown && idx % 2 === 0);
          return {
            role: isUser ? 'user' : 'assistant',
            content: extractContent(node),
          };
        })
        .filter((m) => m.content);
      if (msgs.length > 0) return msgs;
    }
    return extractUniversal(doc);
  }

  function extractPerplexity(doc) {
    const queries = querySelectorAllDeep(doc, 'h1, [data-testid="user-query"], .whitespace-pre-line');
    const answers = querySelectorAllDeep(doc, '.prose, [data-testid="answer"]');
    const combined = [];
    const maxLen = Math.max(queries.length, answers.length);
    for (let i = 0; i < maxLen; i++) {
      if (queries[i]) {
        const q = extractContent(queries[i]);
        if (q) combined.push({ role: 'user', content: q });
      }
      if (answers[i]) {
        const a = extractContent(answers[i]);
        if (a) combined.push({ role: 'assistant', content: a });
      }
    }
    return combined.length > 0 ? combined : extractUniversal(doc);
  }

  function extractGrok(doc) {
    const nodes = querySelectorAllDeep(
      doc,
      '.message-bubble, [data-testid*="message"], [class*="message-content"], [class*="response-content"]'
    );
    const topNodes = topLevelNodes(nodes);
    if (topNodes.length > 0) {
      const msgs = topNodes
        .map((node, idx) => {
          const hint = `${node.getAttribute('data-testid') || ''} ${node.className || ''}`.toLowerCase();
          const isUser = /\b(user|human|prompt|query)\b/.test(hint) || (!/\b(assistant|model|grok|response)\b/.test(hint) && idx % 2 === 0);
          return { role: isUser ? 'user' : 'assistant', content: extractContent(node) };
        })
        .filter((m) => m.content);
      if (msgs.length > 0) return msgs;
    }
    return extractUniversal(doc);
  }

  function extractUniversal(doc) {
    const scope = (doc.querySelector && (doc.querySelector('main') || doc.querySelector('[role="main"]'))) || doc;
    const selector = [
      '[data-message-author-role]',
      '[data-role]',
      '[data-turn-role]',
      '[data-testid*="message"]',
      '[data-testid*="turn"]',
      '[class*="message-content"]',
      '[class*="chat-message"]',
      '[class*="message-bubble"]',
      '[role="article"]',
      'article',
      '.markdown',
      '.prose',
    ].join(', ');

    let candidates = querySelectorAllDeep(scope, selector);
    if (candidates.length === 0 && scope !== doc) {
      candidates = querySelectorAllDeep(doc, selector);
    }

    const topNodes = topLevelNodes(candidates);
    if (topNodes.length > 0) {
      const msgs = topNodes
        .map((node, idx) => {
          const hint = `${node.getAttribute('data-message-author-role') || ''} ${
            node.getAttribute('data-role') || ''
          } ${node.getAttribute('data-turn-role') || ''} ${
            node.getAttribute('data-testid') || ''
          } ${node.className || ''}`.toLowerCase();
          const role = /\b(user|human|prompt|query)\b/.test(hint)
            ? 'user'
            : /\b(assistant|model|bot|ai|response|answer)\b/.test(hint)
              ? 'assistant'
              : idx % 2 === 0
                ? 'user'
                : 'assistant';
          return { role, content: extractContent(node) };
        })
        .filter((m) => m.content && m.content.length > 1);
      if (msgs.length > 0) return msgs;
    }

    // Automatic structural fallback for Tailwind/hashed-CSS UIs without semantic attributes
    const autoFallback = extractMainRegionFallback(doc);
    if (autoFallback.length > 0) {
      return autoFallback;
    }

    // Check user text selection as an explicit override
    const selection = rootScope.getSelection ? String(rootScope.getSelection() || '').trim() : '';
    if (selection) {
      return [{ role: 'user', content: selection }];
    }

    return [];
  }

  function isExcludedContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (['nav', 'aside', 'header', 'footer', 'form', 'textarea', 'script', 'style'].includes(tag)) {
      return true;
    }
    if (el.getAttribute && el.getAttribute('contenteditable') === 'true') return true;
    const role = (el.getAttribute && el.getAttribute('role')) || '';
    if (['navigation', 'complementary', 'banner', 'contentinfo'].includes(role)) return true;
    return false;
  }

  const STRUCTURAL_CONTAINER_TAGS = new Set(['div', 'section', 'article', 'main', 'ul', 'ol']);

  function extractMainRegionFallback(doc) {
    const main =
      (doc.querySelector && (doc.querySelector('main') || doc.querySelector('[role="main"]'))) ||
      doc.body;
    if (!main) return [];

    // If user explicitly highlighted a subset of text, respect that first
    const selection = rootScope.getSelection ? String(rootScope.getSelection() || '').trim() : '';
    if (selection) {
      return [{ role: 'user', content: selection }];
    }

    const blocks = [];
    const visit = (node) => {
      if (!node || node.nodeType !== 1) return;
      if (isIgnoredUiElement(node) || isExcludedContainer(node)) return;

      const text = extractContent(node);
      if (!text || text.length < 2) return;

      const children = Array.from(getRenderChildren(node)).filter(
        (c) => c.nodeType === 1 && !isIgnoredUiElement(c) && !isExcludedContainer(c)
      );

      if (children.length === 1) {
        visit(children[0]);
        return;
      }

      // Only descend into children when they look like structural message wrappers (div/section/article),
      // not prose elements (<p>, <pre>, <ul>, <h1>) inside a single message.
      const structuralChildren = children.filter((c) => {
        const tag = (c.tagName || '').toLowerCase();
        return tag === 'div' || tag === 'section' || tag === 'article';
      });

      if (structuralChildren.length >= 2 && STRUCTURAL_CONTAINER_TAGS.has((node.tagName || '').toLowerCase())) {
        const prevLen = blocks.length;
        for (const ch of structuralChildren) {
          const chText = extractContent(ch);
          if (chText && chText.length >= 2) {
            visit(ch);
          }
        }
        if (blocks.length > prevLen) return;
      }

      blocks.push({ node, text });
    };

    visit(main);

    if (blocks.length >= 2) {
      return blocks
        .filter((b) => b.text.length > 1)
        .map((b, idx) => ({
          role: idx % 2 === 0 ? 'user' : 'assistant',
          content: b.text,
        }));
    }

    const fullText = extractContent(main);
    if (fullText && fullText.length >= 20) {
      return [{ role: 'user', content: fullText }];
    }
    return [];
  }

  function extractConversation(doc, loc) {
    const documentObj = doc || rootScope.document;
    const locationObj = loc || rootScope.location || { hostname: '', href: '' };
    const provider = detectProvider(locationObj.hostname);

    let messages = [];
    switch (provider) {
      case 'chatgpt':
        messages = extractChatGpt(documentObj);
        break;
      case 'claude':
        messages = extractClaude(documentObj);
        break;
      case 'gemini':
        messages = extractGemini(documentObj);
        break;
      case 'aistudio':
        messages = extractAiStudio(documentObj);
        break;
      case 'deepseek':
        messages = extractDeepSeek(documentObj);
        break;
      case 'perplexity':
        messages = extractPerplexity(documentObj);
        break;
      case 'grok':
        messages = extractGrok(documentObj);
        break;
      default:
        messages = extractUniversal(documentObj);
        break;
    }

    messages = deduplicateSequential(messages);

    const rawTitle = (documentObj.title || '')
      .replace(/\s*[-|•]\s*(ChatGPT|Claude|Google Gemini|Google AI Studio|DeepSeek|Perplexity|Grok).*$/i, '')
      .trim();

    return {
      provider,
      title: rawTitle || '',
      url: locationObj.href || '',
      capturedAt: new Date().toISOString(),
      messages,
      diagnostics: {
        hostname: locationObj.hostname || '',
        hasMain: Boolean(documentObj.querySelector && documentObj.querySelector('main')),
        articleCount: querySelectorAllDeep(documentObj, 'article').length,
        markdownCount: querySelectorAllDeep(documentObj, '.markdown, .prose').length,
      },
    };
  }

  const api = {
    UI_CHROME_SELECTORS,
    detectProvider,
    querySelectorAllDeep,
    htmlToMarkdown,
    extractConversation,
    extractChatGpt,
    extractClaude,
    extractGemini,
    extractGrok,
    extractUniversal,
  };

  rootScope.__ContextBridgeExtractors = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);

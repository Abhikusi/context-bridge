import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/content/extractors.js';

const extractors = globalThis.__ContextBridgeExtractors;

function textNode(value) {
  return { nodeType: 3, nodeValue: value };
}

function el(tagName, attrs = {}, children = []) {
  const node = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    className: attrs.class || '',
    attrs,
    childNodes: children,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    contains(target) {
      if (target === node) return true;
      return children.some((c) => c.nodeType === 1 && c.contains(target));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const selectors = selector.split(',').map((s) => s.trim());
      const hits = [];
      const visit = (cur) => {
        if (!cur || cur.nodeType !== 1) return;
        for (const s of selectors) {
          if (matchesSimpleSelector(cur, s)) {
            hits.push(cur);
            break;
          }
        }
        for (const ch of cur.childNodes || []) visit(ch);
      };
      for (const ch of children) visit(ch);
      return hits;
    },
  };
  return node;
}

function matchesSimpleSelector(node, selector) {
  if (selector === 'code' || selector === 'tr' || selector === 'th' || selector === 'td') {
    return node.tagName.toLowerCase() === selector;
  }
  if (selector === 'th, td') {
    return ['th', 'td'].includes(node.tagName.toLowerCase());
  }
  if (selector === 'user-query' || selector === 'model-response') {
    return node.tagName.toLowerCase() === selector;
  }
  if (selector.startsWith('.')) {
    const cls = selector.slice(1);
    return (node.className || '').split(/\s+/).includes(cls);
  }
  const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
  if (attrMatch) {
    const val = node.getAttribute(attrMatch[1]);
    if (attrMatch[2] !== undefined) return val === attrMatch[2];
    return val !== null;
  }
  return false;
}

test('detectProvider identifies major LLM web hosts', () => {
  assert.equal(extractors.detectProvider('chatgpt.com'), 'chatgpt');
  assert.equal(extractors.detectProvider('claude.ai'), 'claude');
  assert.equal(extractors.detectProvider('gemini.google.com'), 'gemini');
  assert.equal(extractors.detectProvider('aistudio.google.com'), 'aistudio');
  assert.equal(extractors.detectProvider('example.com'), 'universal');
});

test('htmlToMarkdown preserves fenced code blocks, lists, and ignores Copy buttons', () => {
  const dom = el('div', {}, [
    el('p', {}, [textNode('Use '), el('code', {}, [textNode('npm test')]), textNode(' to verify:')]),
    el('pre', {}, [
      el('button', {}, [textNode('Copy code')]),
      el('code', { class: 'language-js' }, [textNode('const x = 42;\n')]),
    ]),
    el('ul', {}, [
      el('li', {}, [textNode('First item')]),
      el('li', {}, [textNode('Second item')]),
    ]),
  ]);

  const md = extractors.htmlToMarkdown(dom);
  assert.match(md, /Use `npm test` to verify:/);
  assert.match(md, /```js\nconst x = 42;\n```/);
  assert.doesNotMatch(md, /Copy code/);
  assert.match(md, /- First item\n- Second item/);
});

test('extractConversation extracts ChatGPT, Claude, and Gemini turns accurately', () => {
  const chatgptDoc = {
    title: 'API Design - ChatGPT',
    querySelectorAll(sel) {
      return el('body', {}, [
        el('div', { 'data-message-author-role': 'user' }, [el('p', {}, [textNode('Design REST API')])]),
        el('div', { 'data-message-author-role': 'assistant' }, [
          el('div', { class: 'markdown' }, [el('p', {}, [textNode('Use GET /items')])]),
        ]),
      ]).querySelectorAll(sel);
    },
  };

  const res1 = extractors.extractConversation(chatgptDoc, {
    hostname: 'chatgpt.com',
    href: 'https://chatgpt.com/c/123',
  });
  assert.equal(res1.provider, 'chatgpt');
  assert.equal(res1.title, 'API Design');
  assert.deepEqual(res1.messages, [
    { role: 'user', content: 'Design REST API' },
    { role: 'assistant', content: 'Use GET /items' },
  ]);

  const claudeDoc = {
    title: 'Claude',
    querySelectorAll(sel) {
      return el('body', {}, [
        el('div', { 'data-testid': 'user-message' }, [el('p', {}, [textNode('Explain ownership')])]),
        el('div', { class: 'font-claude-response' }, [el('p', {}, [textNode('Each value has one owner.')])]),
      ]).querySelectorAll(sel);
    },
  };

  const res2 = extractors.extractConversation(claudeDoc, {
    hostname: 'claude.ai',
    href: 'https://claude.ai/chat/abc',
  });
  assert.equal(res2.provider, 'claude');
  assert.deepEqual(res2.messages, [
    { role: 'user', content: 'Explain ownership' },
    { role: 'assistant', content: 'Each value has one owner.' },
  ]);

  const geminiDoc = {
    title: 'Gemini',
    querySelectorAll(sel) {
      return el('body', {}, [
        el('user-query', {}, [el('div', { class: 'query-text' }, [textNode('Write SQL')])]),
        el('model-response', {}, [el('div', { class: 'markdown' }, [textNode('SELECT 1;')])]),
      ]).querySelectorAll(sel);
    },
  };

  const res3 = extractors.extractConversation(geminiDoc, {
    hostname: 'gemini.google.com',
    href: 'https://gemini.google.com/app/xyz',
  });
  assert.equal(res3.provider, 'gemini');
  assert.deepEqual(res3.messages, [
    { role: 'user', content: 'Write SQL' },
    { role: 'assistant', content: 'SELECT 1;' },
  ]);
});

test('extractConversation pierces open shadowRoot and falls back cleanly on unknown layouts', () => {
  const shadowHost = {
    nodeType: 1,
    tagName: 'CUSTOM-CHAT',
    className: '',
    childNodes: [],
    getAttribute() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    shadowRoot: el('div', {}, [
      el('div', { 'data-message-author-role': 'user' }, [el('p', {}, [textNode('Shadow prompt')])]),
      el('div', { 'data-message-author-role': 'assistant' }, [el('p', {}, [textNode('Shadow reply')])]),
    ]),
  };

  const shadowDoc = {
    title: 'ChatGPT',
    documentElement: el('html', {}, [shadowHost]),
    querySelectorAll() {
      return [];
    },
  };

  const res = extractors.extractConversation(shadowDoc, {
    hostname: 'chatgpt.com',
    href: 'https://chatgpt.com/c/shadow',
  });
  assert.deepEqual(res.messages, [
    { role: 'user', content: 'Shadow prompt' },
    { role: 'assistant', content: 'Shadow reply' },
  ]);
});

test('extractConversation reads Tailwind-only chat layouts automatically without Ctrl+A selection', () => {
  const mainNode = el('main', {}, [
    el('div', { class: 'flex flex-col gap-4' }, [
      el('div', { class: 'rounded-xl p-3 bg-blue-900' }, [
        el('p', {}, [textNode('How do I reverse a linked list?')]),
      ]),
      el('div', { class: 'rounded-xl p-3 bg-slate-800' }, [
        el('p', {}, [textNode('Use three pointers: prev, curr, next.')]),
        el('pre', {}, [el('code', { class: 'language-js' }, [textNode('let prev = null;\n')])]),
      ]),
    ]),
    el('form', {}, [el('textarea', {}, [])]),
  ]);

  const tailwindDoc = {
    title: 'Custom AI Chat',
    querySelector(sel) {
      return sel === 'main' ? mainNode : null;
    },
    querySelectorAll() {
      return [];
    },
  };

  const res = extractors.extractConversation(tailwindDoc, {
    hostname: 'custom-llm.example.com',
    href: 'https://custom-llm.example.com/chat/1',
  });
  assert.equal(res.messages.length, 2);
  assert.equal(res.messages[0].role, 'user');
  assert.match(res.messages[0].content, /reverse a linked list/);
  assert.equal(res.messages[1].role, 'assistant');
  assert.match(res.messages[1].content, /```js\nlet prev = null;\n```/);
});

test('extractConversation ignores hidden or aria-hidden cached SPA chat containers', () => {
  const hiddenOldChat = el('div', { 'aria-hidden': 'true' }, [
    el('div', { 'data-message-author-role': 'user' }, [el('p', {}, [textNode('Old hidden chat')])]),
  ]);
  const activeChat = el('div', {}, [
    el('div', { 'data-message-author-role': 'user' }, [el('p', {}, [textNode('Active visible chat')])]),
    el('div', { 'data-message-author-role': 'assistant' }, [el('p', {}, [textNode('Active reply')])]),
  ]);

  // Wire parentNode for hasHiddenAncestor check
  hiddenOldChat.childNodes[0].parentNode = hiddenOldChat;

  const spaDoc = {
    title: 'ChatGPT',
    querySelectorAll(sel) {
      return el('body', {}, [hiddenOldChat, activeChat]).querySelectorAll(sel);
    },
  };

  const res = extractors.extractConversation(spaDoc, {
    hostname: 'chatgpt.com',
    href: 'https://chatgpt.com/c/new',
  });
  assert.deepEqual(res.messages, [
    { role: 'user', content: 'Active visible chat' },
    { role: 'assistant', content: 'Active reply' },
  ]);
});

import { buildCapsule, normalizeConversation } from './lib/capsule-engine.js';

const COMPANION_URL = 'http://127.0.0.1:4789';

const NEW_CHAT_URLS = {
  chatgpt: 'https://chatgpt.com/',
  claude: 'https://claude.ai/new',
  gemini: 'https://gemini.google.com/app',
  aistudio: 'https://aistudio.google.com/prompts/new_chat',
  deepseek: 'https://chat.deepseek.com/',
  perplexity: 'https://www.perplexity.ai/',
  grok: 'https://grok.com/',
};

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function captureFromTab(tab) {
  const tabUrl = tab?.url || '';
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(tabUrl)) {
    throw new Error(`Cannot read browser internal page (${tabUrl}). Switch to an open LLM chat tab.`);
  }

  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    files: ['content/extractors.js'],
  });

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: () => {
      if (!globalThis.__ContextBridgeExtractors) return null;
      return globalThis.__ContextBridgeExtractors.extractConversation(document, location);
    },
  });

  const frameResults = (results || []).filter((r) => r?.result);
  const topFrame = frameResults.find((r) => r.frameId === 0 && r.result?.messages?.length > 0);
  const best =
    topFrame?.result ||
    frameResults
      .map((r) => r.result)
      .sort((a, b) => (b.messages?.length || 0) - (a.messages?.length || 0))[0];

  if (!best || !Array.isArray(best.messages) || best.messages.length === 0) {
    await chrome.storage.local.remove(['lastCaptured', 'lastCapsule']);
    const host = best?.diagnostics?.hostname || tabUrl || 'this page';
    const provider = best?.provider || 'unknown';
    throw new Error(
      `No conversation turns detected on ${host} (${provider}). Make sure an active chat thread is open—or highlight the chat text and click Read Active Chat.`
    );
  }

  return normalizeConversation({
    ...best,
    url: best.url || tabUrl,
  });
}

async function syncToCompanion(conversation, capsuleOptions = {}) {
  try {
    const res = await fetch(`${COMPANION_URL}/api/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation, options: capsuleOptions }),
    });
    if (!res.ok) return { synced: false };
    return { synced: true, data: await res.json() };
  } catch {
    return { synced: false };
  }
}

async function saveLocalHistory(conversation, capsule) {
  const { history = [] } = await chrome.storage.local.get('history');
  const entry = {
    id: conversation.id,
    title: conversation.title,
    provider: conversation.provider,
    url: conversation.url,
    capturedAt: conversation.capturedAt,
    stats: capsule.stats,
    lastMode: capsule.mode,
  };
  const updated = [entry, ...history.filter((h) => h.id !== entry.id)].slice(0, 25);
  await chrome.storage.local.set({
    history: updated,
    lastCaptured: conversation,
    lastCapsule: capsule,
  });
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(); // Proceed even if SPA keeps loading background assets
    }, timeoutMs);

    function listener(updatedId, changeInfo) {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function openAndInjectTarget(targetUrl, capsuleText, autoSubmit) {
  const newTab = await chrome.tabs.create({ url: targetUrl, active: true });
  await waitForTabComplete(newTab.id);

  // Give SPAs like ChatGPT / Claude / Gemini a moment to hydrate React/ProseMirror
  await new Promise((r) => setTimeout(r, 1200));

  await chrome.scripting.executeScript({
    target: { tabId: newTab.id },
    files: ['content/injector.js'],
  });

  const injectRes = await chrome.scripting.executeScript({
    target: { tabId: newTab.id },
    func: (text, submitFlag) => {
      if (!globalThis.__ContextBridgeInjector) {
        return { ok: false, error: 'Injector unavailable' };
      }
      return globalThis.__ContextBridgeInjector.waitForComposerAndInject({
        text,
        autoSubmit: submitFlag,
        timeoutMs: 15000,
      });
    },
    args: [capsuleText, Boolean(autoSubmit)],
  });

  return {
    tabId: newTab.id,
    injection: injectRes?.[0]?.result || { ok: false },
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'CAPTURE_ACTIVE_TAB') {
        const tab = await getActiveTab();
        if (!tab?.id) throw new Error('No active browser tab.');
        const conversation = await captureFromTab(tab);
        const capsule = buildCapsule(conversation, msg.options || {});
        await saveLocalHistory(conversation, capsule);
        const companion = await syncToCompanion(conversation, msg.options || {});
        sendResponse({ ok: true, conversation, capsule, companionSynced: companion.synced });
        return;
      }

      if (msg.type === 'BUILD_AND_CONTINUE') {
        const { conversation, options, targetProvider, autoSubmit } = msg;
        if (!conversation) throw new Error('Missing conversation payload.');

        let capsule = null;
        let companionSynced = false;

        // If AI distillation is requested, ask the local companion server first
        if (options?.useAiDistill) {
          const res = await fetch(`${COMPANION_URL}/api/capsule/build`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ conversation, options }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || 'Companion AI distillation failed.');
          }
          const data = await res.json();
          capsule = data.capsule;
          companionSynced = true;
        } else {
          capsule = buildCapsule(conversation, options || {});
          const syncRes = await syncToCompanion(conversation, options || {});
          companionSynced = syncRes.synced;
        }

        await saveLocalHistory(conversation, capsule);

        const resolvedProvider =
          targetProvider === 'same' ? conversation.provider : targetProvider;
        const targetUrl = NEW_CHAT_URLS[resolvedProvider];

        if (!targetUrl) {
          // Clipboard / Download / Unknown target handled in popup
          sendResponse({ ok: true, capsule, companionSynced, openedTab: false });
          return;
        }

        const tabResult = await openAndInjectTarget(targetUrl, capsule.prompt, autoSubmit);
        sendResponse({
          ok: true,
          capsule,
          companionSynced,
          openedTab: true,
          ...tabResult,
        });
        return;
      }

      if (msg.type === 'CHECK_COMPANION') {
        try {
          const res = await fetch(`${COMPANION_URL}/api/health`);
          const data = await res.json();
          sendResponse({ ok: true, online: true, data });
        } catch {
          sendResponse({ ok: true, online: false });
        }
        return;
      }

      sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true; // Keep message channel open for async response
});

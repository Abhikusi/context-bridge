import { buildCapsule } from '../lib/capsule-engine.js';

const COMPANION_URL = 'http://127.0.0.1:4789';

const els = {
  companionBtn: document.getElementById('companion-btn'),
  companionLabel: document.getElementById('companion-label'),
  captureBtn: document.getElementById('capture-btn'),
  captureStatus: document.getElementById('capture-status'),
  statsCard: document.getElementById('stats-card'),
  chatTitle: document.getElementById('chat-title'),
  providerBadge: document.getElementById('provider-badge'),
  statTurns: document.getElementById('stat-turns'),
  statCode: document.getElementById('stat-code'),
  statRawTokens: document.getElementById('stat-raw-tokens'),
  statCapsuleTokens: document.getElementById('stat-capsule-tokens'),
  modeSelect: document.getElementById('mode-select'),
  recentTurns: document.getElementById('recent-turns'),
  targetSelect: document.getElementById('target-select'),
  followupInput: document.getElementById('followup-input'),
  aiDistillToggle: document.getElementById('ai-distill-toggle'),
  autoSubmitToggle: document.getElementById('auto-submit-toggle'),
  chunkNav: document.getElementById('chunk-nav'),
  chunkCount: document.getElementById('chunk-count'),
  chunkButtons: document.getElementById('chunk-buttons'),
  continueBtn: document.getElementById('continue-btn'),
  copyBtn: document.getElementById('copy-btn'),
  downloadBtn: document.getElementById('download-btn'),
  capsulePreview: document.getElementById('capsule-preview'),
  feedbackBanner: document.getElementById('feedback-banner'),
};

let currentConversation = null;
let currentCapsule = null;
let activeChunkIndex = 0;

function getOptions() {
  return {
    mode: els.modeSelect.value,
    recentTurns: Number(els.recentTurns.value || 6),
    followUpInstruction: els.followupInput.value.trim(),
    useAiDistill: els.aiDistillToggle.checked,
  };
}

function showBanner(message, isError = false) {
  els.feedbackBanner.textContent = message;
  els.feedbackBanner.classList.remove('hidden', 'error');
  if (isError) els.feedbackBanner.classList.add('error');
}

function renderCapsuleState() {
  if (!currentConversation) return;
  currentCapsule = buildCapsule(currentConversation, getOptions());

  els.statsCard.classList.remove('hidden');
  els.chatTitle.textContent = currentConversation.title;
  els.providerBadge.textContent = currentConversation.provider;
  els.statTurns.textContent = String(currentCapsule.stats.totalTurns);
  els.statCode.textContent = String(currentCapsule.stats.codeBlockCount);
  els.statRawTokens.textContent = currentCapsule.stats.rawTokens.toLocaleString();
  els.statCapsuleTokens.textContent = currentCapsule.stats.capsuleTokens.toLocaleString();

  const chunks = currentCapsule.chunks || [currentCapsule.prompt];
  if (activeChunkIndex >= chunks.length) activeChunkIndex = 0;

  if (currentCapsule.mode === 'chunked' && chunks.length > 1) {
    els.chunkNav.classList.remove('hidden');
    els.chunkCount.textContent = String(chunks.length);
    els.chunkButtons.innerHTML = '';
    chunks.forEach((_, idx) => {
      const btn = document.createElement('button');
      btn.className = `chunk-btn ${idx === activeChunkIndex ? 'active' : ''}`;
      btn.textContent = `Copy Part ${idx + 1}`;
      btn.addEventListener('click', async () => {
        activeChunkIndex = idx;
        await navigator.clipboard.writeText(chunks[idx]);
        renderCapsuleState();
        showBanner(`Copied Part ${idx + 1}/${chunks.length} to clipboard.`);
      });
      els.chunkButtons.appendChild(btn);
    });
  } else {
    els.chunkNav.classList.add('hidden');
  }

  els.capsulePreview.textContent = chunks[activeChunkIndex] || currentCapsule.prompt;
  els.continueBtn.disabled = false;
  els.copyBtn.disabled = false;
  els.downloadBtn.disabled = false;
}

async function checkCompanionStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'CHECK_COMPANION' });
    if (res?.online) {
      els.companionBtn.classList.remove('pill-offline');
      els.companionBtn.classList.add('pill-online');
      els.companionLabel.textContent = 'Companion Online';
    } else {
      els.companionBtn.classList.add('pill-offline');
      els.companionBtn.classList.remove('pill-online');
      els.companionLabel.textContent = 'Standalone';
    }
  } catch {
    els.companionLabel.textContent = 'Standalone';
  }
}

function resetCaptureState() {
  currentConversation = null;
  currentCapsule = null;
  activeChunkIndex = 0;
  els.statsCard.classList.add('hidden');
  els.chunkNav.classList.add('hidden');
  els.chunkButtons.innerHTML = '';
  els.capsulePreview.textContent = '';
  els.continueBtn.disabled = true;
  els.copyBtn.disabled = true;
  els.downloadBtn.disabled = true;
}

async function captureActiveChat() {
  resetCaptureState();
  els.captureBtn.disabled = true;
  els.captureStatus.textContent = 'Reading DOM turns...';
  els.feedbackBanner.classList.add('hidden');

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'CAPTURE_ACTIVE_TAB',
      options: getOptions(),
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'Could not capture active tab.');
    }
    currentConversation = res.conversation;
    activeChunkIndex = 0;
    els.captureStatus.textContent = res.companionSynced
      ? 'Captured & archived locally'
      : 'Captured from active tab';
    renderCapsuleState();
  } catch (err) {
    resetCaptureState();
    els.captureStatus.textContent = 'No chat detected on tab';
    showBanner(err.message || 'Open a ChatGPT, Claude, or Gemini chat tab and click Read Active Chat.', true);
  } finally {
    els.captureBtn.disabled = false;
  }
}

async function handleContinue() {
  if (!currentConversation) return;
  const targetProvider = els.targetSelect.value;

  if (targetProvider === 'clipboard') {
    const text = currentCapsule?.chunks?.[activeChunkIndex] || currentCapsule?.prompt || '';
    await navigator.clipboard.writeText(text);
    showBanner('Context capsule copied to clipboard!');
    return;
  }

  els.continueBtn.disabled = true;
  els.continueBtn.textContent = 'Opening New Chat...';
  els.feedbackBanner.classList.add('hidden');

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'BUILD_AND_CONTINUE',
      conversation: currentConversation,
      options: getOptions(),
      targetProvider,
      autoSubmit: els.autoSubmitToggle.checked,
    });

    if (!res?.ok) {
      throw new Error(res?.error || 'Handoff failed.');
    }

    currentCapsule = res.capsule;
    showBanner('New chat opened and context capsule injected!');
  } catch (err) {
    showBanner(err.message || 'Could not inject into target tab.', true);
  } finally {
    els.continueBtn.disabled = false;
    els.continueBtn.textContent = 'Continue in New Chat';
  }
}

function handleDownload() {
  if (!currentCapsule || !currentConversation) return;
  const blob = new Blob([currentCapsule.prompt], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = (currentConversation.title || 'context-capsule')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48);
  a.href = url;
  a.download = `${safeName || 'context-capsule'}.md`;
  a.click();
  URL.revokeObjectURL(url);
  showBanner('Downloaded Markdown capsule.');
}

els.companionBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: COMPANION_URL });
});

els.captureBtn.addEventListener('click', captureActiveChat);
els.continueBtn.addEventListener('click', handleContinue);
els.copyBtn.addEventListener('click', async () => {
  const text = currentCapsule?.chunks?.[activeChunkIndex] || currentCapsule?.prompt || '';
  if (!text) return;
  await navigator.clipboard.writeText(text);
  showBanner('Copied capsule to clipboard.');
});
els.downloadBtn.addEventListener('click', handleDownload);

[els.modeSelect, els.recentTurns, els.followupInput].forEach((el) => {
  el.addEventListener('input', renderCapsuleState);
});

// Initialize popup state
(async function init() {
  resetCaptureState();
  await Promise.all([checkCompanionStatus(), captureActiveChat()]);
})();

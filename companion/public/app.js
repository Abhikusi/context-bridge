import { buildCapsule } from '/shared/capsule-engine.js';

const els = {
  convList: document.getElementById('conv-list'),
  convCount: document.getElementById('conv-count'),
  searchInput: document.getElementById('search-input'),
  providerFilter: document.getElementById('provider-filter'),
  searchResultsSection: document.getElementById('search-results-section'),
  searchResultsList: document.getElementById('search-results-list'),
  emptyState: document.getElementById('empty-state'),
  workspace: document.getElementById('workspace'),
  detailTitle: document.getElementById('detail-title'),
  detailProvider: document.getElementById('detail-provider'),
  detailMeta: document.getElementById('detail-meta'),
  deleteConvBtn: document.getElementById('delete-conv-btn'),
  capMode: document.getElementById('cap-mode'),
  capRecent: document.getElementById('cap-recent'),
  capFollowup: document.getElementById('cap-followup'),
  capDistill: document.getElementById('cap-distill'),
  rebuildBtn: document.getElementById('rebuild-btn'),
  copyCapsuleBtn: document.getElementById('copy-capsule-btn'),
  downloadCapsuleBtn: document.getElementById('download-capsule-btn'),
  capStats: document.getElementById('cap-stats'),
  capOutput: document.getElementById('cap-output'),
  turnsContainer: document.getElementById('turns-container'),
  importModal: document.getElementById('import-modal'),
  openImportBtn: document.getElementById('open-import-btn'),
  closeImportBtn: document.getElementById('close-import-btn'),
  importTitle: document.getElementById('import-title'),
  importProvider: document.getElementById('import-provider'),
  importText: document.getElementById('import-text'),
  submitImportBtn: document.getElementById('submit-import-btn'),
  settingsModal: document.getElementById('settings-modal'),
  openSettingsBtn: document.getElementById('open-settings-btn'),
  closeSettingsBtn: document.getElementById('close-settings-btn'),
  setProvider: document.getElementById('set-provider'),
  setModel: document.getElementById('set-model'),
  setApikey: document.getElementById('set-apikey'),
  setKeyStatus: document.getElementById('set-key-status'),
  saveSettingsBtn: document.getElementById('save-settings-btn'),
};

let activeConv = null;
let activeCapsule = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function loadConversations() {
  const q = els.searchInput.value.trim();
  const provider = els.providerFilter.value;
  const { items } = await api(
    `/api/conversations?q=${encodeURIComponent(q)}&provider=${encodeURIComponent(provider)}`
  );
  els.convCount.textContent = String(items.length);
  els.convList.innerHTML = '';

  for (const item of items) {
    const btn = document.createElement('button');
    btn.className = `list-item ${activeConv?.id === item.id ? 'active' : ''}`;
    btn.innerHTML = `
      <div class="item-top">
        <span class="item-title"></span>
        <span class="badge"></span>
      </div>
      <div class="item-sub">
        <span>${item.turnCount} turns · ${item.codeBlockCount || 0} code</span>
        <span>${new Date(item.capturedAt).toLocaleDateString()}</span>
      </div>
    `;
    btn.querySelector('.item-title').textContent = item.title;
    btn.querySelector('.badge').textContent = item.provider;
    btn.addEventListener('click', () => selectConversation(item.id));
    els.convList.appendChild(btn);
  }

  if (q.length >= 2) {
    const { matches } = await api(`/api/search?q=${encodeURIComponent(q)}&limit=10`);
    if (matches.length > 0) {
      els.searchResultsSection.classList.remove('hidden');
      els.searchResultsList.innerHTML = '';
      for (const m of matches) {
        const el = document.createElement('button');
        el.className = 'list-item';
        el.innerHTML = `
          <div class="item-top">
            <span class="item-title"></span>
            <span class="badge">Turn ${m.turnIndex}</span>
          </div>
          <div class="item-sub"><span class="snippet"></span></div>
        `;
        el.querySelector('.item-title').textContent = m.title;
        el.querySelector('.snippet').textContent = m.snippet;
        el.addEventListener('click', () => selectConversation(m.conversationId));
        els.searchResultsList.appendChild(el);
      }
    } else {
      els.searchResultsSection.classList.add('hidden');
    }
  } else {
    els.searchResultsSection.classList.add('hidden');
  }
}

async function selectConversation(id) {
  const { conversation } = await api(`/api/conversations/${encodeURIComponent(id)}`);
  activeConv = conversation;
  els.emptyState.classList.add('hidden');
  els.workspace.classList.remove('hidden');

  els.detailTitle.textContent = conversation.title;
  els.detailProvider.textContent = conversation.provider;
  els.detailMeta.textContent = `${conversation.messages.length} turns · Captured ${new Date(
    conversation.capturedAt
  ).toLocaleString()}${conversation.url ? ` · ${conversation.url}` : ''}`;

  renderTurns(conversation.messages);
  renderLocalCapsule();
  loadConversations();
}

function renderTurns(messages) {
  els.turnsContainer.innerHTML = '';
  for (const m of messages) {
    const div = document.createElement('div');
    div.className = `turn-card ${m.role}`;
    const hdr = document.createElement('div');
    hdr.className = 'turn-header';
    hdr.textContent = `Turn ${m.index} · ${m.role}`;
    const body = document.createElement('div');
    body.className = 'turn-body';
    body.textContent = m.content;
    div.appendChild(hdr);
    div.appendChild(body);
    els.turnsContainer.appendChild(div);
  }
}

function getCapsuleOptions() {
  return {
    mode: els.capMode.value,
    recentTurns: Number(els.capRecent.value || 6),
    followUpInstruction: els.capFollowup.value.trim(),
    useAiDistill: els.capDistill.checked,
  };
}

function renderLocalCapsule() {
  if (!activeConv) return;
  activeCapsule = buildCapsule(activeConv, getCapsuleOptions());
  updateCapsuleView(activeCapsule);
}

function updateCapsuleView(capsule) {
  const s = capsule.stats;
  els.capStats.textContent = `Mode: ${capsule.mode} | ${s.totalTurns} turns | ${s.codeBlockCount} code blocks preserved | ${s.rawTokens.toLocaleString()} raw tokens → ${s.capsuleTokens.toLocaleString()} capsule tokens${
    s.chunkCount > 1 ? ` (${s.chunkCount} chunks)` : ''
  }`;
  els.capOutput.textContent =
    capsule.chunks.length > 1
      ? capsule.chunks.map((c, i) => `===== PART ${i + 1}/${capsule.chunks.length} =====\n${c}`).join('\n\n')
      : capsule.prompt;
}

els.rebuildBtn.addEventListener('click', async () => {
  if (!activeConv) return;
  const options = getCapsuleOptions();
  if (!options.useAiDistill) {
    renderLocalCapsule();
    return;
  }
  els.rebuildBtn.disabled = true;
  els.rebuildBtn.textContent = 'Distilling...';
  try {
    const { capsule } = await api('/api/capsule/build', {
      method: 'POST',
      body: JSON.stringify({ conversationId: activeConv.id, options }),
    });
    activeCapsule = capsule;
    updateCapsuleView(capsule);
  } catch (err) {
    alert(err.message);
  } finally {
    els.rebuildBtn.disabled = false;
    els.rebuildBtn.textContent = 'Build Capsule';
  }
});

[els.capMode, els.capRecent, els.capFollowup].forEach((el) => {
  el.addEventListener('input', () => {
    if (!els.capDistill.checked) renderLocalCapsule();
  });
});

els.copyCapsuleBtn.addEventListener('click', async () => {
  if (!activeCapsule) return;
  await navigator.clipboard.writeText(activeCapsule.prompt);
  els.copyCapsuleBtn.textContent = 'Copied!';
  setTimeout(() => {
    els.copyCapsuleBtn.textContent = 'Copy Capsule';
  }, 1500);
});

els.downloadCapsuleBtn.addEventListener('click', () => {
  if (!activeCapsule || !activeConv) return;
  const blob = new Blob([activeCapsule.prompt], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${activeConv.id}.md`;
  a.click();
  URL.revokeObjectURL(url);
});

els.deleteConvBtn.addEventListener('click', async () => {
  if (!activeConv) return;
  await api(`/api/conversations/${encodeURIComponent(activeConv.id)}`, { method: 'DELETE' });
  activeConv = null;
  activeCapsule = null;
  els.workspace.classList.add('hidden');
  els.emptyState.classList.remove('hidden');
  loadConversations();
});

els.searchInput.addEventListener('input', loadConversations);
els.providerFilter.addEventListener('change', loadConversations);

// Import Modal
els.openImportBtn.addEventListener('click', () => els.importModal.showModal());
els.closeImportBtn.addEventListener('click', () => els.importModal.close());
els.submitImportBtn.addEventListener('click', async () => {
  const rawText = els.importText.value.trim();
  if (!rawText) return;
  try {
    const { conversation } = await api('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({
        rawText,
        meta: {
          title: els.importTitle.value.trim(),
          provider: els.importProvider.value,
        },
      }),
    });
    els.importText.value = '';
    els.importTitle.value = '';
    els.importModal.close();
    await loadConversations();
    await selectConversation(conversation.id);
  } catch (err) {
    alert(err.message);
  }
});

// Settings Modal
els.openSettingsBtn.addEventListener('click', async () => {
  const s = await api('/api/settings');
  els.setProvider.value = s.llmProvider || 'openai';
  els.setModel.value = s.model || '';
  els.setApikey.value = '';
  els.setKeyStatus.textContent = s.hasApiKey ? `(Saved: ${s.maskedKey})` : '(Not configured)';
  els.settingsModal.showModal();
});
els.closeSettingsBtn.addEventListener('click', () => els.settingsModal.close());
els.saveSettingsBtn.addEventListener('click', async () => {
  await api('/api/settings', {
    method: 'POST',
    body: JSON.stringify({
      llmProvider: els.setProvider.value,
      model: els.setModel.value.trim(),
      apiKey: els.setApikey.value.trim() ? els.setApikey.value.trim() : '__UNCHANGED__',
    }),
  });
  els.settingsModal.close();
});

loadConversations();

const STORAGE_KEYS = {
  serverUrl: 'jarvis_server_url',
  apiKey: 'jarvis_api_key',
  sessionId: 'jarvis_session_id',
  ttsEnabled: 'jarvis_tts_enabled',
  installDismissed: 'jarvis_ios_install_dismissed',
};

function normalizeServerUrl(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/+$/, '');
}

function isStaticGitHubPagesHost() {
  return window.location.hostname.endsWith('.github.io');
}

function readInitialServerUrl() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = normalizeServerUrl(params.get('server'));
  if (fromQuery) {
    localStorage.setItem(STORAGE_KEYS.serverUrl, fromQuery);
    params.delete('server');
    const cleanQuery = params.toString();
    const cleanUrl =
      window.location.pathname + (cleanQuery ? `?${cleanQuery}` : '');
    window.history.replaceState({}, '', cleanUrl);
    return fromQuery;
  }
  return normalizeServerUrl(localStorage.getItem(STORAGE_KEYS.serverUrl));
}

const state = {
  serverUrl: readInitialServerUrl(),
  apiKey: localStorage.getItem(STORAGE_KEYS.apiKey) || '',
  sessionId: getOrCreateSessionId(),
  ttsEnabled: localStorage.getItem(STORAGE_KEYS.ttsEnabled) === 'true',
  connected: false,
  busy: false,
  health: null,
  mediaRecorder: null,
  mediaStream: null,
  audioChunks: [],
  recordingStartedAt: 0,
  recordingTimerId: null,
  recordingCanceled: false,
};

function apiUrl(path) {
  return `${state.serverUrl}${path}`;
}

function getOrCreateSessionId() {
  let id = localStorage.getItem(STORAGE_KEYS.sessionId);
  if (!id) {
    const suffix =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    id = `pwa:${suffix}`;
    localStorage.setItem(STORAGE_KEYS.sessionId, id);
  }
  return id;
}

// DOM Elements
const els = {
  authOverlay: document.getElementById('auth-overlay'),
  authForm: document.getElementById('auth-form'),
  authHint: document.getElementById('auth-hint'),
  serverUrlInput: document.getElementById('server-url-input'),
  apiKeyInput: document.getElementById('api-key-input'),
  previewModeBtn: document.getElementById('preview-mode-btn'),
  authError: document.getElementById('auth-error'),
  statusOrb: document.getElementById('status-orb'),
  statusSubtitle: document.getElementById('status-subtitle'),
  ttsToggle: document.getElementById('tts-toggle'),
  settingsTtsBtn: document.getElementById('settings-tts-btn'),
  clearChatBtn: document.getElementById('clear-chat-btn'),
  iosInstallBanner: document.getElementById('ios-install-banner'),
  dismissInstallBtn: document.getElementById('dismiss-install-btn'),
  messagesList: document.getElementById('messages-list'),
  emptyState: document.getElementById('empty-state'),
  chatForm: document.getElementById('chat-form'),
  chatInput: document.getElementById('chat-input'),
  sendBtn: document.getElementById('send-btn'),
  micBtn: document.getElementById('mic-btn'),
  recordingBar: document.getElementById('recording-bar'),
  recordingTimer: document.getElementById('recording-timer'),
  cancelRecordBtn: document.getElementById('cancel-record-btn'),
  sendRecordBtn: document.getElementById('send-record-btn'),
  connectorsList: document.getElementById('connectors-list'),
  channelsList: document.getElementById('channels-list'),
  googleCtaCard: document.getElementById('google-cta-card'),
  googleConnectLink: document.getElementById('google-connect-link'),
  refreshConnectorsBtn: document.getElementById('refresh-connectors-btn'),
  memoryForm: document.getElementById('memory-form'),
  memKey: document.getElementById('mem-key'),
  memCategory: document.getElementById('mem-category'),
  memValue: document.getElementById('mem-value'),
  memoryList: document.getElementById('memory-list'),
  refreshMemoryBtn: document.getElementById('refresh-memory-btn'),
  serverUrlLabel: document.getElementById('server-url-label'),
  sessionIdLabel: document.getElementById('session-id-label'),
  disconnectGoogleBtn: document.getElementById('disconnect-google-btn'),
  changeKeyBtn: document.getElementById('change-key-btn'),
};

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (state.apiKey) {
    headers.Authorization = `Bearer ${state.apiKey}`;
  }
  return headers;
}

async function apiFetch(path, options = {}) {
  if (isStaticGitHubPagesHost() && !state.serverUrl) {
    throw new Error('Укажите URL вашего Jarvis API-сервера в настройках.');
  }
  const res = await fetch(apiUrl(path), {
    ...options,
    headers: authHeaders(options.headers || {}),
  });
  if (res.status === 401) {
    showAuthOverlay('Неверный или отсутствующий API-ключ');
    throw new Error('Unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMessageHtml(text) {
  let html = escapeHtml(text);
  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Auto-link URLs
  html = html.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  return html;
}

function setOrbStatus(mode, subtitle) {
  els.statusOrb.classList.remove('thinking', 'recording');
  if (mode === 'thinking') els.statusOrb.classList.add('thinking');
  if (mode === 'recording') els.statusOrb.classList.add('recording');
  if (subtitle) {
    els.statusSubtitle.textContent = subtitle;
  }
}

function syncTtsUi() {
  els.ttsToggle.textContent = state.ttsEnabled ? '🔊' : '🔇';
  els.ttsToggle.classList.toggle('active', state.ttsEnabled);
  els.settingsTtsBtn.textContent = state.ttsEnabled ? 'Вкл 🔊' : 'Выкл';
}

function speakText(text) {
  if (!state.ttsEnabled || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text.replace(/[`*_#]/g, ''));
    utter.lang = 'ru-RU';
    utter.rate = 1.03;
    window.speechSynthesis.speak(utter);
  } catch {
    // Ignore speech synthesis errors on restricted platforms
  }
}

function appendBubble(role, text, toolCalls = []) {
  els.emptyState.classList.add('hidden');
  const row = document.createElement('div');
  row.className = `msg-row ${role}`;

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.innerHTML = formatMessageHtml(text);
  row.appendChild(bubble);

  if (toolCalls && toolCalls.length > 0) {
    const badges = document.createElement('div');
    badges.className = 'tool-badges';
    const uniqueTools = [...new Set(toolCalls.map((t) => t.toolName))];
    for (const name of uniqueTools) {
      const badge = document.createElement('span');
      badge.className = 'tool-badge';
      badge.textContent = `⚡ ${name}`;
      badges.appendChild(badge);
    }
    row.appendChild(badges);
  }

  els.messagesList.appendChild(row);
  els.messagesList.scrollTop = els.messagesList.scrollHeight;
  return row;
}

function setBusy(busy, statusLabel) {
  state.busy = busy;
  els.sendBtn.disabled = busy;
  els.micBtn.disabled = busy;
  if (busy) {
    setOrbStatus('thinking', statusLabel || 'Джарвис думает...');
  } else {
    const llmLabel = state.health?.llm
      ? `${state.health.llm.provider}/${state.health.llm.model}`
      : 'Онлайн';
    setOrbStatus('idle', llmLabel);
  }
}

async function sendTextMessage(text) {
  const clean = text.trim();
  if (!clean || state.busy) return;

  els.chatInput.value = '';
  autoResizeTextarea();
  appendBubble('user', clean);
  setBusy(true, 'Выполняю запрос...');

  try {
    const data = await apiFetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: state.sessionId,
        userId: state.sessionId,
        userName: 'iPhone',
        text: clean,
      }),
    });
    appendBubble('assistant', data.text, data.toolCalls);
    speakText(data.text);
  } catch (err) {
    appendBubble('assistant', `⚠️ Ошибка: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

async function loadChatHistory() {
  try {
    const data = await apiFetch(
      `/api/sessions/${encodeURIComponent(state.sessionId)}/messages?limit=40`
    );
    // Clear existing rendered bubbles except emptyState
    for (const child of Array.from(els.messagesList.children)) {
      if (child !== els.emptyState) child.remove();
    }
    if (data.messages && data.messages.length > 0) {
      els.emptyState.classList.add('hidden');
      for (const msg of data.messages) {
        appendBubble(msg.role, msg.content);
      }
    } else {
      els.emptyState.classList.remove('hidden');
    }
  } catch {
    // Handled by apiFetch
  }
}

async function loadConnectors() {
  if (els.googleConnectLink) {
    els.googleConnectLink.href = apiUrl('/auth/google');
  }
  if (isStaticGitHubPagesHost() && !state.serverUrl) {
    els.googleCtaCard.classList.add('hidden');
    els.connectorsList.innerHTML =
      '<div class="card"><p class="muted">PWA работает на GitHub Pages. Подключите ваш Jarvis API-сервер во вкладке «Память → Настроить», чтобы увидеть статус Gmail, Google Drive и Calendar.</p></div>';
    els.channelsList.innerHTML = '';
    return;
  }
  try {
    const [health, connectorsData] = await Promise.all([
      fetch(apiUrl('/health')).then((r) => r.json()),
      apiFetch('/api/connectors'),
    ]);
    state.health = health;
    if (!state.busy) {
      setOrbStatus('idle', `${health.llm.provider}/${health.llm.model}`);
    }

    const connectors = connectorsData.connectors || [];
    const googleNeedsAuth = connectors.some(
      (c) => ['gmail', 'google_drive', 'google_calendar'].includes(c.id) && !c.ready
    );
    els.googleCtaCard.classList.toggle('hidden', !googleNeedsAuth);

    els.connectorsList.innerHTML = '';
    for (const c of connectors) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="card-top">
          <span class="card-title">${escapeHtml(c.name)}</span>
          <span class="pill ${c.ready ? 'pill--ok' : 'pill--warn'}">
            ${c.ready ? 'Подключён' : 'Нужна настройка'}
          </span>
        </div>
        <p class="muted">${escapeHtml(c.status)}</p>
        ${
          c.tools?.length
            ? `<div class="tool-badges">${c.tools
                .map((t) => `<span class="tool-badge">${escapeHtml(t)}</span>`)
                .join('')}</div>`
            : ''
        }
      `;
      els.connectorsList.appendChild(card);
    }

    els.channelsList.innerHTML = '';
    const channelRows = [
      {
        name: 'iPhone PWA (это приложение)',
        ready: true,
        detail: `Активно • сессия ${state.sessionId}`,
      },
      {
        name: 'Telegram Bot API',
        ready: health.channels.telegram !== 'disabled',
        detail:
          health.channels.telegram === 'disabled'
            ? 'Отключён (задайте TELEGRAM_BOT_TOKEN в .env)'
            : `Активен (режим: ${health.channels.telegram})`,
      },
      {
        name: 'WhatsApp API',
        ready: health.channels.whatsapp !== 'disabled',
        detail:
          health.channels.whatsapp === 'disabled'
            ? 'Отключён (задайте WHATSAPP_PROVIDER в .env)'
            : `Активен (провайдер: ${health.channels.whatsapp})`,
      },
    ];

    for (const ch of channelRows) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="card-top">
          <span class="card-title">${escapeHtml(ch.name)}</span>
          <span class="pill ${ch.ready ? 'pill--ok' : 'pill--warn'}">
            ${ch.ready ? 'Активен' : 'Выкл'}
          </span>
        </div>
        <p class="muted">${escapeHtml(ch.detail)}</p>
      `;
      els.channelsList.appendChild(card);
    }
  } catch {
    // Handled by apiFetch
  }
}

async function loadMemories() {
  try {
    const data = await apiFetch('/api/memory');
    els.memoryList.innerHTML = '';
    const items = data.items || [];
    if (items.length === 0) {
      els.memoryList.innerHTML =
        '<div class="card"><p class="muted">Память пока пуста. Напишите Джарвису «Запомни, что...» или добавьте факт выше.</p></div>';
      return;
    }

    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div class="card-top">
          <span class="card-title">${escapeHtml(item.key)}</span>
          <button class="btn-danger" type="button" data-delete-key="${escapeHtml(item.key)}">Удалить</button>
        </div>
        <p style="margin:0 0 6px;font-size:14px;">${escapeHtml(item.value)}</p>
        <span class="tool-badge">${escapeHtml(item.category)}</span>
      `;
      els.memoryList.appendChild(card);
    }
  } catch {
    // Handled by apiFetch
  }
}

// ==========================================
// iPhone Voice Recording (MediaRecorder)
// ==========================================
function pickAudioMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

async function startVoiceRecording() {
  if (state.busy || state.mediaRecorder) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    appendBubble(
      'assistant',
      '⚠️ Запись голоса недоступна в этом браузере. На iPhone микрофон работает только по HTTPS (или localhost).'
    );
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = pickAudioMimeType();
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);

    state.mediaStream = stream;
    state.mediaRecorder = recorder;
    state.audioChunks = [];
    state.recordingCanceled = false;
    state.recordingStartedAt = Date.now();

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        state.audioChunks.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      clearInterval(state.recordingTimerId);
      state.recordingTimerId = null;
      els.recordingBar.classList.add('hidden');
      els.micBtn.classList.remove('recording');
      state.mediaStream?.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
      state.mediaRecorder = null;

      if (state.recordingCanceled || state.audioChunks.length === 0) {
        setBusy(false);
        return;
      }

      const finalMime = recorder.mimeType || mimeType || 'audio/mp4';
      const ext = finalMime.includes('webm')
        ? 'webm'
        : finalMime.includes('ogg')
          ? 'ogg'
          : 'm4a';
      const blob = new Blob(state.audioChunks, { type: finalMime });
      await sendVoiceBlob(blob, `voice.${ext}`);
    };

    recorder.start();
    els.micBtn.classList.add('recording');
    els.recordingBar.classList.remove('hidden');
    setOrbStatus('recording', 'Слушаю...');
    updateRecordingTimer();
    state.recordingTimerId = setInterval(updateRecordingTimer, 500);
  } catch (err) {
    appendBubble('assistant', `⚠️ Нет доступа к микрофону: ${err.message}`);
  }
}

function updateRecordingTimer() {
  const sec = Math.floor((Date.now() - state.recordingStartedAt) / 1000);
  const mins = Math.floor(sec / 60);
  const rem = String(sec % 60).padStart(2, '0');
  els.recordingTimer.textContent = `Запись ${mins}:${rem}`;
}

function stopVoiceRecording(cancel = false) {
  if (!state.mediaRecorder) return;
  state.recordingCanceled = cancel;
  state.mediaRecorder.stop();
}

async function sendVoiceBlob(blob, fileName) {
  appendBubble('user', '🎙️ Голосовое сообщение');
  setBusy(true, 'Распознаю голос...');

  try {
    const form = new FormData();
    form.append('audio', blob, fileName);
    form.append('sessionId', state.sessionId);
    form.append('userId', state.sessionId);
    form.append('userName', 'iPhone');

    const data = await apiFetch('/api/chat/voice', {
      method: 'POST',
      body: form,
    });
    appendBubble('assistant', data.text, data.toolCalls);
    speakText(data.text);
  } catch (err) {
    appendBubble('assistant', `⚠️ Ошибка голосового запроса: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// ==========================================
// Auth & Bootstrap
// ==========================================
function syncServerLabels() {
  els.serverUrlLabel.textContent =
    state.serverUrl || (isStaticGitHubPagesHost() ? 'Не задан' : 'Текущий хост');
  if (els.googleConnectLink) {
    els.googleConnectLink.href = apiUrl('/auth/google');
  }
}

function showAuthOverlay(message = '') {
  els.serverUrlInput.value = state.serverUrl;
  els.apiKeyInput.value = state.apiKey;
  if (isStaticGitHubPagesHost()) {
    els.authHint.innerHTML =
      'PWA запущено на <strong>GitHub Pages</strong>. Укажите HTTPS-адрес вашего API-сервера Jarvis (например, через <code>cloudflared</code> или VPS) и <code>JARVIS_API_KEY</code>.';
  } else {
    els.authHint.innerHTML =
      'Введите ключ доступа <code>JARVIS_API_KEY</code> (URL сервера можно оставить пустым для текущего хоста).';
  }
  els.authOverlay.classList.remove('hidden');
  if (message) {
    els.authError.textContent = message;
    els.authError.classList.remove('hidden');
  } else {
    els.authError.classList.add('hidden');
  }
}

function hideAuthOverlay() {
  els.authOverlay.classList.add('hidden');
  els.authError.classList.add('hidden');
}

function maybeShowIosInstallHint() {
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  const dismissed = localStorage.getItem(STORAGE_KEYS.installDismissed) === '1';

  if (isIos && !isStandalone && !dismissed) {
    els.iosInstallBanner.classList.remove('hidden');
  }
}

function autoResizeTextarea() {
  els.chatInput.style.height = 'auto';
  els.chatInput.style.height = `${Math.min(els.chatInput.scrollHeight, 120)}px`;
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });

  if (tabName === 'connectors') void loadConnectors();
  if (tabName === 'memory') void loadMemories();
}

async function connectToServer() {
  const health = await fetch(apiUrl('/health')).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });
  state.health = health;

  if (health.authRequired && !state.apiKey) {
    showAuthOverlay();
    return false;
  }

  await apiFetch('/api/auth/check');
  state.connected = true;
  hideAuthOverlay();
  syncServerLabels();
  await Promise.all([loadChatHistory(), loadConnectors()]);
  return true;
}

async function bootstrap() {
  els.sessionIdLabel.textContent = state.sessionId;
  syncServerLabels();
  syncTtsUi();
  maybeShowIosInstallHint();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  if (isStaticGitHubPagesHost() && !state.serverUrl) {
    setOrbStatus('idle', 'Ожидает URL сервера');
    showAuthOverlay();
    return;
  }

  try {
    await connectToServer();
  } catch (err) {
    if (err.message !== 'Unauthorized') {
      setOrbStatus('idle', 'Сервер недоступен');
      if (isStaticGitHubPagesHost()) {
        showAuthOverlay(
          `Не удалось подключиться к ${state.serverUrl}: проверьте, что сервер запущен и доступен по HTTPS.`
        );
      }
    }
  }
}

// ==========================================
// Event Listeners
// ==========================================
els.authForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const nextUrl = normalizeServerUrl(els.serverUrlInput.value);
  const nextKey = els.apiKeyInput.value.trim();

  if (isStaticGitHubPagesHost() && !nextUrl) {
    showAuthOverlay('Для GitHub Pages укажите HTTPS-адрес вашего API-сервера.');
    return;
  }

  state.serverUrl = nextUrl;
  state.apiKey = nextKey;
  if (nextUrl) {
    localStorage.setItem(STORAGE_KEYS.serverUrl, nextUrl);
  } else {
    localStorage.removeItem(STORAGE_KEYS.serverUrl);
  }
  if (nextKey) {
    localStorage.setItem(STORAGE_KEYS.apiKey, nextKey);
  } else {
    localStorage.removeItem(STORAGE_KEYS.apiKey);
  }

  try {
    await connectToServer();
  } catch (err) {
    const msg =
      err.message === 'Unauthorized'
        ? 'Неверный JARVIS_API_KEY. Попробуйте снова.'
        : `Не удалось подключиться: ${err.message}`;
    showAuthOverlay(msg);
  }
});

els.previewModeBtn.addEventListener('click', () => {
  hideAuthOverlay();
  setOrbStatus('idle', 'Режим просмотра (без сервера)');
});

els.chatForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  void sendTextMessage(els.chatInput.value);
});

els.chatInput.addEventListener('input', autoResizeTextarea);
els.chatInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    void sendTextMessage(els.chatInput.value);
  }
});

els.micBtn.addEventListener('click', () => {
  if (state.mediaRecorder) {
    stopVoiceRecording(false);
  } else {
    void startVoiceRecording();
  }
});

els.cancelRecordBtn.addEventListener('click', () => stopVoiceRecording(true));
els.sendRecordBtn.addEventListener('click', () => stopVoiceRecording(false));

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    void sendTextMessage(chip.dataset.prompt || '');
  });
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

const toggleTts = () => {
  state.ttsEnabled = !state.ttsEnabled;
  localStorage.setItem(STORAGE_KEYS.ttsEnabled, String(state.ttsEnabled));
  syncTtsUi();
};
els.ttsToggle.addEventListener('click', toggleTts);
els.settingsTtsBtn.addEventListener('click', toggleTts);

els.clearChatBtn.addEventListener('click', async () => {
  if (!confirm('Очистить историю текущего диалога?')) return;
  await apiFetch(`/api/sessions/${encodeURIComponent(state.sessionId)}`, {
    method: 'DELETE',
  });
  await loadChatHistory();
});

els.refreshConnectorsBtn.addEventListener('click', () => void loadConnectors());
els.refreshMemoryBtn.addEventListener('click', () => void loadMemories());

els.memoryForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  await apiFetch('/api/memory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      key: els.memKey.value.trim(),
      value: els.memValue.value.trim(),
      category: els.memCategory.value.trim() || 'general',
    }),
  });
  els.memKey.value = '';
  els.memValue.value = '';
  await loadMemories();
});

els.memoryList.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-delete-key]');
  if (!btn) return;
  const key = btn.getAttribute('data-delete-key');
  if (!key) return;
  await apiFetch(`/api/memory/${encodeURIComponent(key)}`, {
    method: 'DELETE',
  });
  await loadMemories();
});

els.disconnectGoogleBtn.addEventListener('click', async () => {
  if (!confirm('Отключить Google Workspace (Gmail, Drive, Calendar)?')) return;
  await apiFetch('/auth/google/disconnect', { method: 'POST' });
  await loadConnectors();
});

els.changeKeyBtn.addEventListener('click', () => {
  els.apiKeyInput.value = '';
  showAuthOverlay();
});

els.dismissInstallBtn.addEventListener('click', () => {
  localStorage.setItem(STORAGE_KEYS.installDismissed, '1');
  els.iosInstallBanner.classList.add('hidden');
});

void bootstrap();

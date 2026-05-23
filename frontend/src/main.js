// API base resolution order:
//   1. ?api=http://host:port in the URL (one-shot override, then persisted)
//   2. localStorage.api_base
//   3. default http://localhost:8000
const _qs = new URLSearchParams(window.location.search);
const _qsApi = _qs.get('api');
if (_qsApi) {
  try { localStorage.setItem('api_base', _qsApi); } catch (_) {}
  // Clean the query so it doesn't stay in the URL
  const u = new URL(window.location.href);
  u.searchParams.delete('api');
  window.history.replaceState({}, '', u.toString());
}
const API    = (localStorage.getItem('api_base') || 'http://localhost:8000').replace(/\/+$/, '');
const WS_API = API.startsWith('https://') ? API.replace('https://', 'wss://') : API.replace('http://', 'ws://');
console.info('[SecureChat] API base =', API);

const HKDF_SALT = new TextEncoder().encode('secure-chat-e2e-hkdf-salt-v1');
const HKDF_INFO = new TextEncoder().encode('secure-chat-e2e-aes-key-v1');

// Max image size before compression (bytes)
const MAX_IMAGE_BYTES = 1_800_000;
// Max compressed image dimension
const MAX_IMG_DIM = 1200;

// Emoji palette (grouped)
const EMOJI_GROUPS = [
  { label: 'Smileys', emojis: ['😀','😂','😍','😎','🥹','😭','🤔','😤','🥳','😴','🤩','😇','🫡','😬','🙃','🤯','😱','🥺','😏','🤗'] },
  { label: 'Gestes', emojis: ['👍','👎','👋','🤝','🙏','👏','🫶','❤️','🔥','💯','✅','🚀','💀','👀','🎉','💪','🫠','🫣','🤌','✌️'] },
  { label: 'Objets', emojis: ['🔐','💻','📱','🎵','📸','🎮','🍕','☕','🍺','🎁','📚','🌍','⚡','🛡️','🔑','🧩','🪄','💡','🎯','🏆'] },
];

let state = {
  token:            localStorage.getItem('token'),
  username:         localStorage.getItem('username'),
  avatar:           localStorage.getItem('avatar') || null,
  privateKey:       null,
  publicKeyB64:     null,
  selectedContact:  null,
  selectedHasKey:   false,
  ws:               null,
  wsPingTimer:      null,
  wsReconnectTimer: null,
  wsManualClose:    false,
  contacts:         [],
  pubKeyCache:      {},
  emojiPickerOpen:  false,
  profileModalOpen: false,
  // Pagination
  msgSkip:          0,
  msgLimit:         50,
  msgTotal:         0,
  msgLoading:       false,
  // Typing indicator
  typingTimer:      null,
  typingVisible:    {},   // { username: timeoutId }
  // Notifications
  notifPermission:  (typeof Notification !== 'undefined') ? Notification.permission : 'denied',
  // Unread badges per sender { username: count }
  unreadCounts:     {},
};

// ── Clock ─────────────────────────────────────────────────────────────────────
function tick() {
  const el = document.getElementById('authClock');
  if (el) el.textContent = new Date().toLocaleTimeString('fr-FR', { hour12: false });
}
setInterval(tick, 1000);
tick();

// ── Toast ─────────────────────────────────────────────────────────────────────
let toastT;
function showToast(msg, type = 'success') {
  const el      = document.getElementById('toast');
  const icon    = document.getElementById('toastIcon');
  const msgEl   = document.getElementById('toastMsg');
  const inner   = document.getElementById('toastInner');
  const colors  = { success: '#00ff87', error: '#ff4757', info: '#ffb347' };
  const borders = { success: 'rgba(0,255,135,0.3)', error: 'rgba(255,71,87,0.3)', info: 'rgba(255,179,71,0.3)' };
  icon.textContent  = type === 'success' ? 'OK' : type === 'error' ? 'ERR' : 'INFO';
  icon.style.color  = colors[type]  || colors.success;
  inner.style.borderColor = borders[type] || borders.success;
  msgEl.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.add('hidden'), 3500);
}

// ── Router ────────────────────────────────────────────────────────────────────
const VIEWS = ['home', 'login', 'register', 'app'];

function navigate(view, opts = {}) {
  if (!VIEWS.includes(view)) view = 'home';
  // Don't allow visiting auth views when logged in
  if (state.token && state.username && view !== 'app') view = 'app';
  // Don't allow app view without login
  if (view === 'app' && !(state.token && state.username)) view = 'home';

  // Hide all views
  const els = {
    home:     document.getElementById('viewHome'),
    login:    document.getElementById('viewLogin'),
    register: document.getElementById('viewRegister'),
    app:      document.getElementById('chatApp'),
  };
  Object.entries(els).forEach(([k, el]) => {
    if (!el) return;
    el.classList.add('hidden');
    el.classList.remove('flex', 'flex-col');
  });

  const target = els[view];
  if (target) {
    target.classList.remove('hidden');
    target.classList.add(view === 'app' ? 'flex' : 'flex');
    if (view === 'app') target.classList.add('flex-col');
    else if (view === 'home') target.classList.add('flex-col');
  }

  if (!opts.skipHash) {
    const newHash = `#${view}`;
    if (window.location.hash !== newHash) {
      history.pushState({ view }, '', newHash);
    }
  }

  // Focus first input on auth views
  if (view === 'login')    setTimeout(() => document.getElementById('loginUsername')?.focus(), 50);
  if (view === 'register') setTimeout(() => document.getElementById('regUsername')?.focus(), 50);
}
window.navigate = navigate;

window.addEventListener('hashchange', () => {
  const v = (window.location.hash || '#home').slice(1);
  navigate(v, { skipHash: true });
});
window.addEventListener('popstate', () => {
  const v = (window.location.hash || '#home').slice(1);
  navigate(v, { skipHash: true });
});

// ── Form helpers ──────────────────────────────────────────────────────────────
function setFieldError(inputId, msg) {
  const input = document.getElementById(inputId);
  const errEl = document.querySelector(`[data-error-for="${inputId}"]`);
  if (errEl) errEl.textContent = msg || '';
  if (input) {
    if (msg) input.classList.add('border-t-red/60');
    else     input.classList.remove('border-t-red/60');
  }
}

function clearFormErrors(formId) {
  const form = document.getElementById(formId);
  if (!form) return;
  form.querySelectorAll('[data-error-for]').forEach(el => (el.textContent = ''));
  form.querySelectorAll('input').forEach(i => i.classList.remove('border-t-red/60'));
  const general = form.querySelector('[id$="FormError"]');
  if (general) { general.classList.add('hidden'); general.textContent = ''; }
}

function showFormError(formId, msg, type = 'error') {
  const el = document.querySelector(`#${formId} [id$="FormError"]`) || document.getElementById(`${formId.replace('Form','')}FormError`);
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  const isErr = type === 'error';
  el.style.color       = isErr ? '#ff4757' : '#00ff87';
  el.style.borderColor = isErr ? 'rgba(255,71,87,0.3)' : 'rgba(0,255,135,0.3)';
  el.style.background  = isErr ? 'rgba(255,71,87,0.05)' : 'rgba(0,255,135,0.05)';
}

function setSubmittingState(btnId, submitting) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  btn.disabled = submitting;
  const label   = btn.querySelector('[data-btn-label]');
  const spinner = btn.querySelector('[data-btn-spinner]');
  if (label)   label.classList.toggle('hidden',   submitting);
  if (spinner) spinner.classList.toggle('hidden', !submitting);
}

const USERNAME_RE = /^[a-zA-Z0-9_.\-]+$/;
function validateUsername(v) {
  if (!v) return 'Username requis.';
  if (v.length < 3)  return 'Au moins 3 caractères.';
  if (v.length > 50) return 'Maximum 50 caractères.';
  if (!USERNAME_RE.test(v)) return 'Lettres, chiffres, _ . - uniquement.';
  return '';
}
function validatePassword(v) {
  if (!v) return 'Mot de passe requis.';
  if (v.length < 6)   return 'Au moins 6 caractères.';
  if (v.length > 128) return 'Maximum 128 caractères.';
  return '';
}

// Password strength: 0-100
function passwordStrength(p) {
  if (!p) return { score: 0, label: '—', color: '#2a5940' };
  let score = 0;
  if (p.length >= 6)  score += 20;
  if (p.length >= 10) score += 20;
  if (p.length >= 14) score += 15;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score += 15;
  if (/[0-9]/.test(p)) score += 15;
  if (/[^A-Za-z0-9]/.test(p)) score += 15;
  score = Math.min(score, 100);
  let label, color;
  if (score < 30)      { label = 'faible';  color = '#ff4757'; }
  else if (score < 60) { label = 'moyen';   color = '#ffb347'; }
  else if (score < 85) { label = 'bon';     color = '#45d4fa'; }
  else                 { label = 'excellent'; color = '#00ff87'; }
  return { score, label, color };
}

// ── Byte helpers ──────────────────────────────────────────────────────────────
function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}
function isUnauthorized(res) { return res && res.status === 401; }
async function safeJson(res) {
  try { return await res.json(); } catch (_) { return {}; }
}

// ── Crypto ────────────────────────────────────────────────────────────────────
async function generateKeyPair() {
  return crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
}
async function exportPublicKey(key) {
  const raw = await crypto.subtle.exportKey('raw', key);
  return bytesToBase64(new Uint8Array(raw));
}
async function importPublicKey(b64) {
  const raw = base64ToBytes(b64);
  return crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
}
async function deriveAESKey(privKey, pubKey) {
  const sharedBits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey }, privKey, 256);
  const hkdfKey    = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypt any string payload (text, or JSON-encoded media envelope).
 * Returns { ciphertext, nonce } — both base64.
 */
async function encryptPayload(plaintext, recipPubB64) {
  const recipKey = await importPublicKey(recipPubB64);
  const aesKey   = await deriveAESKey(state.privateKey, recipKey);
  const nonce    = crypto.getRandomValues(new Uint8Array(12));
  const payload  = new TextEncoder().encode(plaintext);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, payload);
  return { ciphertext: bytesToBase64(new Uint8Array(encrypted)), nonce: bytesToBase64(nonce) };
}

/**
 * Decrypt a ciphertext. Returns the raw plaintext string or null on failure.
 */
async function decryptPayload(cipherB64, nonceB64, senderPubB64) {
  try {
    const senderKey = await importPublicKey(senderPubB64);
    const aesKey    = await deriveAESKey(state.privateKey, senderKey);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(nonceB64) },
      aesKey,
      base64ToBytes(cipherB64)
    );
    return new TextDecoder().decode(decrypted);
  } catch (_) {
    return null;
  }
}

async function genKeys() {
  const pair = await generateKeyPair();
  state.privateKey    = pair.privateKey;
  state.publicKeyB64  = await exportPublicKey(pair.publicKey);
  const privateRaw    = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  localStorage.setItem(`privkey_${state.username}`, bytesToBase64(new Uint8Array(privateRaw)));
  localStorage.setItem(`pubkey_${state.username}`,  state.publicKeyB64);
}

// ── Media helpers ─────────────────────────────────────────────────────────────

/**
 * Compress an image File to a base64 data-URL under MAX_IMAGE_BYTES.
 */
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        if (width > MAX_IMG_DIM || height > MAX_IMG_DIM) {
          if (width > height) { height = Math.round((height * MAX_IMG_DIM) / width); width = MAX_IMG_DIM; }
          else                { width  = Math.round((width  * MAX_IMG_DIM) / height); height = MAX_IMG_DIM; }
        }
        canvas.width  = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        // Start at quality 0.85 and reduce until small enough
        let quality = 0.85;
        let dataURL = canvas.toDataURL('image/jpeg', quality);
        while (dataURL.length > MAX_IMAGE_BYTES && quality > 0.2) {
          quality  -= 0.1;
          dataURL   = canvas.toDataURL('image/jpeg', quality);
        }
        if (dataURL.length > MAX_IMAGE_BYTES) {
          reject(new Error('Image trop grande même après compression.'));
        } else {
          resolve(dataURL);
        }
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// ── Avatar helper ─────────────────────────────────────────────────────────────

/**
 * Render an avatar: either an emoji string or a base64 image into a container element.
 * containerEl should be a div with clip-hex + fixed size classes.
 */
function renderAvatar(containerEl, avatar, fallbackChar, bgClass = 'bg-t-green/80') {
  containerEl.innerHTML = '';
  if (avatar && avatar.startsWith('data:image/')) {
    const img = document.createElement('img');
    img.src = avatar;
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:inherit';
    containerEl.appendChild(img);
  } else if (avatar && avatar.trim().length > 0) {
    containerEl.textContent = avatar.trim();
    containerEl.style.fontSize = '1.1em';
  } else {
    containerEl.textContent = (fallbackChar || '?').slice(0, 1).toUpperCase();
    containerEl.className = containerEl.className.replace(/bg-\S+/, bgClass);
  }
}

// ── Auth ──────────────────────────────────────────────────────────────────────
async function doLoginCore(username, password) {
  const form = new FormData();
  form.append('username', username);
  form.append('password', password);
  const res = await fetch(`${API}/login`, { method: 'POST', body: form });
  if (!res.ok) {
    const data = await safeJson(res);
    const err = new Error(data.detail || 'Identifiants incorrects.');
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  state.token       = data.access_token;
  state.username    = username;
  state.avatar      = data.avatar || null;
  state.pubKeyCache = {};
  localStorage.setItem('token',    state.token);
  localStorage.setItem('username', username);
  if (state.avatar) localStorage.setItem('avatar', state.avatar);
  else              localStorage.removeItem('avatar');
  await initCrypto();
  await showApp();
  navigate('app');
}

async function handleLoginSubmit(e) {
  if (e) e.preventDefault();
  clearFormErrors('loginForm');

  const username = document.getElementById('loginUsername').value.trim();
  const password = document.getElementById('loginPassword').value;

  let hasError = false;
  if (!username) { setFieldError('loginUsername', 'Username requis.'); hasError = true; }
  if (!password) { setFieldError('loginPassword', 'Mot de passe requis.'); hasError = true; }
  if (hasError) return;

  setSubmittingState('loginSubmit', true);
  try {
    await doLoginCore(username, password);
  } catch (e) {
    if (e?.status === 429)      showFormError('loginForm', 'Trop de tentatives. Réessaie dans une minute.');
    else if (e?.status === 401) showFormError('loginForm', 'Identifiants incorrects.');
    else if (e?.message)        showFormError('loginForm', e.message);
    else                        showFormError('loginForm', 'Serveur inaccessible.');
  } finally {
    setSubmittingState('loginSubmit', false);
  }
}

async function handleRegisterSubmit(e) {
  if (e) e.preventDefault();
  clearFormErrors('registerForm');

  const username = document.getElementById('regUsername').value.trim();
  const password = document.getElementById('regPassword').value;
  const confirm  = document.getElementById('regPasswordConfirm').value;

  let hasError = false;
  const uErr = validateUsername(username);
  if (uErr) { setFieldError('regUsername', uErr); hasError = true; }
  const pErr = validatePassword(password);
  if (pErr) { setFieldError('regPassword', pErr); hasError = true; }
  if (!confirm) {
    setFieldError('regPasswordConfirm', 'Confirme le mot de passe.'); hasError = true;
  } else if (password !== confirm) {
    setFieldError('regPasswordConfirm', 'Les mots de passe ne correspondent pas.'); hasError = true;
  }
  if (hasError) return;

  setSubmittingState('registerSubmit', true);
  try {
    const res = await fetch(`${API}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const data = await safeJson(res);
      if (res.status === 400 && /pris/i.test(data.detail || '')) {
        setFieldError('regUsername', data.detail);
      } else if (res.status === 429) {
        showFormError('registerForm', 'Trop de tentatives. Réessaie dans une minute.');
      } else {
        showFormError('registerForm', data.detail || 'Erreur lors de l\'inscription.');
      }
      return;
    }
    // Auto-login on success
    showFormError('registerForm', 'Compte créé — connexion en cours…', 'success');
    await doLoginCore(username, password);
  } catch (_) {
    showFormError('registerForm', 'Serveur inaccessible.');
  } finally {
    setSubmittingState('registerSubmit', false);
  }
}

async function initCrypto() {
  const status = document.getElementById('cryptoStatus');
  status.textContent  = 'initialisation...';
  status.style.color  = '#ffb347';

  const privStored = localStorage.getItem(`privkey_${state.username}`);
  const pubStored  = localStorage.getItem(`pubkey_${state.username}`);

  if (privStored && pubStored) {
    try {
      state.privateKey   = await crypto.subtle.importKey(
        'pkcs8', base64ToBytes(privStored),
        { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']
      );
      state.publicKeyB64 = pubStored;
    } catch (_) {
      localStorage.removeItem(`privkey_${state.username}`);
      localStorage.removeItem(`pubkey_${state.username}`);
      await genKeys();
    }
  } else {
    await genKeys();
  }

  const uploadRes = await fetch(`${API}/keys/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
    body: JSON.stringify({ public_key: state.publicKeyB64 })
  }).catch(() => null);

  if (!uploadRes)                  { showToast('Upload de clé impossible (réseau).', 'error'); }
  else if (isUnauthorized(uploadRes)) { showToast('Session expirée.', 'error'); doLogout(); return; }
  else if (!uploadRes.ok)          { showToast('Upload de clé refusé.', 'error'); }

  status.textContent = '● Clés actives';
  status.style.color = '#00ff87';
}

function resetWsState() {
  if (state.wsPingTimer)      { clearInterval(state.wsPingTimer);   state.wsPingTimer      = null; }
  if (state.wsReconnectTimer) { clearTimeout(state.wsReconnectTimer); state.wsReconnectTimer = null; }
}

function doLogout() {
  state.wsManualClose = true;
  resetWsState();
  if (state.ws) { try { state.ws.close(); } catch (_) {} }

  localStorage.removeItem('token');
  localStorage.removeItem('username');
  localStorage.removeItem('avatar');
  localStorage.removeItem('last_contact');

  state = {
    token: null, username: null, avatar: null,
    privateKey: null, publicKeyB64: null,
    selectedContact: null, selectedHasKey: false,
    ws: null, wsPingTimer: null, wsReconnectTimer: null, wsManualClose: false,
    contacts: [], pubKeyCache: {}, emojiPickerOpen: false, profileModalOpen: false,
    msgSkip: 0, msgLimit: 50, msgTotal: 0, msgLoading: false,
    typingTimer: null, typingVisible: {},
    notifPermission: (typeof Notification !== 'undefined') ? Notification.permission : 'denied',
    unreadCounts: {},
  };

  navigate('home');
}

// ── App bootstrap ─────────────────────────────────────────────────────────────
async function showApp() {
  document.getElementById('viewHome')?.classList.add('hidden');
  document.getElementById('viewLogin')?.classList.add('hidden');
  document.getElementById('viewRegister')?.classList.add('hidden');
  const chat = document.getElementById('chatApp');
  chat.classList.remove('hidden');
  chat.classList.add('flex', 'flex-col');
  document.getElementById('currentUserLabel').textContent = state.username;

  const topAvatar = document.getElementById('topbarAvatar');
  if (topAvatar) renderAvatar(topAvatar, state.avatar, state.username, 'bg-t-green/80');

  state.selectedContact = null;
  state.selectedHasKey  = false;

  // Ask for browser notification permission once
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    Notification.requestPermission().then(p => { state.notifPermission = p; }).catch(() => {});
  }

  await loadContacts();
  connectWebSocket();

  // Wire up scroll listener (once) for scroll-to-bottom button visibility
  const msgList = document.getElementById('messagesList');
  if (msgList && !msgList.dataset.scrollWired) {
    msgList.addEventListener('scroll', () => {
      if (isNearBottom(msgList)) hideScrollButton();
      else if (state.selectedContact) showScrollButton();
    });
    msgList.dataset.scrollWired = '1';
  }

  // Auto-select last contact if we still have it
  const lastContact = localStorage.getItem('last_contact');
  if (lastContact) {
    const found = state.contacts.find(c => c.username === lastContact);
    if (found) selectContact(found.username, Boolean(found.has_key), found.avatar);
  }
}

// ── Contacts ──────────────────────────────────────────────────────────────────
async function loadContacts() {
  try {
    const res = await fetch(`${API}/users`, { headers: { Authorization: `Bearer ${state.token}` } });
    if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); return; }
    if (!res.ok) { showToast('Erreur chargement contacts.', 'error'); return; }
    const users = await res.json();
    state.contacts = Array.isArray(users) ? users : [];
    await loadUnreadCounts();
    renderContacts(state.contacts);
  } catch (_) { showToast('Réseau indisponible.', 'error'); }
}

async function loadUnreadCounts() {
  try {
    const res = await fetch(`${API}/messages/unread/all`, {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!res.ok) return;
    const data = await res.json();
    state.unreadCounts = (data && typeof data === 'object') ? data : {};
  } catch (_) { /* silent */ }
}

function renderContacts(contacts) {
  const list = document.getElementById('contactsList');
  list.innerHTML = '';

  if (!contacts.length) {
    const empty = document.createElement('div');
    empty.className = 'flex flex-col items-center justify-center h-32 text-t-muted text-xs font-mono gap-2 px-4 text-center';
    empty.innerHTML = '<span class="text-2xl opacity-50">∅</span><span>Aucun utilisateur</span>';
    list.appendChild(empty);
    return;
  }

  // Sort: unread first (desc), then with-key, then alphabetical
  const sorted = [...contacts].sort((a, b) => {
    const ua = state.unreadCounts[a.username] || 0;
    const ub = state.unreadCounts[b.username] || 0;
    if (ua !== ub) return ub - ua;
    if (a.has_key !== b.has_key) return a.has_key ? -1 : 1;
    return a.username.localeCompare(b.username);
  });

  sorted.forEach((u) => {
    const unread = state.unreadCounts[u.username] || 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.username = u.username;
    btn.className = [
      'w-full text-left px-4 py-3 border-b border-t-border hover:bg-t-hover',
      'transition-all duration-150 border-l-2 border-l-transparent contact-item'
    ].join(' ');
    if (state.selectedContact === u.username) btn.classList.add('contact-active');
    btn.addEventListener('click', () => selectContact(u.username, Boolean(u.has_key), u.avatar));

    const row = document.createElement('div');
    row.className = 'flex items-center gap-3';

    const avatarEl = document.createElement('div');
    avatarEl.className = `w-8 h-8 flex items-center justify-center text-xs font-display font-bold text-t-bg flex-shrink-0 clip-hex overflow-hidden ${u.has_key ? 'bg-t-green/80' : 'bg-t-muted/50'}`;
    renderAvatar(avatarEl, u.avatar, u.username, u.has_key ? 'bg-t-green/80' : 'bg-t-muted/50');

    const col = document.createElement('div');
    col.className = 'flex-1 min-w-0';

    const nameRow = document.createElement('div');
    nameRow.className = 'flex items-center justify-between gap-2';

    const name = document.createElement('div');
    name.className = `text-sm font-mono truncate ${unread > 0 ? 'text-t-green font-semibold' : 'text-t-text'}`;
    name.textContent = u.username;
    nameRow.appendChild(name);

    if (unread > 0) {
      const badge = document.createElement('span');
      badge.className = 'bg-t-green text-t-bg text-[10px] font-bold font-mono px-1.5 py-0.5 rounded-full min-w-[18px] text-center leading-tight flex-shrink-0';
      badge.dataset.unreadBadge = u.username;
      badge.textContent = unread > 99 ? '99+' : String(unread);
      nameRow.appendChild(badge);
    }

    const status = document.createElement('div');
    status.className = `text-xs font-mono mt-0.5 ${u.has_key ? 'text-t-green/70' : 'text-t-red/70'}`;
    status.textContent = u.has_key ? 'clé disponible' : 'pas de clé';

    col.appendChild(nameRow);
    col.appendChild(status);
    row.appendChild(avatarEl);
    row.appendChild(col);
    btn.appendChild(row);
    list.appendChild(btn);
  });
}

function filterContacts(q) {
  const query = (q || '').trim().toLowerCase();
  renderContacts(query ? state.contacts.filter(u => u.username.toLowerCase().includes(query)) : state.contacts);
}

async function selectContact(username, hasKey, avatar) {
  state.selectedContact = username;
  state.selectedHasKey  = hasKey;
  state.msgSkip         = 0;
  state.msgTotal        = 0;

  // Clear unread for this contact + persist selection
  if (state.unreadCounts[username]) {
    delete state.unreadCounts[username];
    renderContacts(state.contacts);
  }
  try { localStorage.setItem('last_contact', username); } catch (_) {}

  document.querySelectorAll('.contact-item').forEach(el =>
    el.classList.toggle('contact-active', el.dataset.username === username)
  );

  document.getElementById('chatPlaceholder').classList.add('hidden');
  const chatView = document.getElementById('chatView');
  chatView.classList.remove('hidden');
  chatView.classList.add('flex');

  document.getElementById('chatTitle').textContent = username;

  const chatAvatarEl = document.getElementById('chatAvatar');
  renderAvatar(chatAvatarEl, avatar, username, 'bg-t-green/80');

  document.getElementById('chatKeyStatus').textContent = hasKey ? '🔑' : '⚠️';
  document.getElementById('chatSubtitle').textContent  = hasKey
    ? 'ECDH P-256 · chiffrement actif'
    : 'Contact sans clé publique';

  document.getElementById('sendBtn').disabled   = !hasKey;
  document.getElementById('mediaBtn').disabled  = !hasKey;
  document.getElementById('emojiBtn').disabled  = false;
  document.getElementById('voiceBtn').disabled  = !hasKey;

  // Tell the sender their messages have been read
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'read', sender: username }));
  }

  await loadMessages();
  document.getElementById('messageInput').focus();

  // Auto-close sidebar on small screens after selecting a contact
  if (window.matchMedia && window.matchMedia('(max-width: 767px)').matches) {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    sidebar?.classList.add('-translate-x-full');
    sidebar?.classList.remove('translate-x-0');
    overlay?.classList.add('hidden');
  }
}

// ── Messages ──────────────────────────────────────────────────────────────────
async function loadMessages(prepend = false) {
  if (!state.selectedContact || state.msgLoading) return;
  state.msgLoading = true;

  const list = document.getElementById('messagesList');

  if (!prepend) {
    list.innerHTML = '';
    const loading = document.createElement('div');
    loading.id = 'msgsLoading';
    loading.className = 'text-center text-t-muted text-xs font-mono py-8 animate-pulse';
    loading.textContent = 'Déchiffrement...';
    list.appendChild(loading);
  }

  try {
    // Fetch total count for "load more" logic
    if (!prepend) {
      const countRes = await fetch(
        `${API}/messages/${encodeURIComponent(state.selectedContact)}/count`,
        { headers: { Authorization: `Bearer ${state.token}` } }
      );
      if (countRes.ok) {
        const cd = await countRes.json();
        state.msgTotal = cd.total || 0;
      }
    }

    const res = await fetch(
      `${API}/messages/${encodeURIComponent(state.selectedContact)}?skip=${state.msgSkip}&limit=${state.msgLimit}`,
      { headers: { Authorization: `Bearer ${state.token}` } }
    );
    if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); return; }
    if (!res.ok) throw new Error('load messages failed');

    const messages = await res.json();

    if (!prepend) {
      list.innerHTML = '';
    } else {
      // Remove the "load more" button if it exists
      document.getElementById('loadMoreBtn')?.remove();
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      if (!prepend) {
        const emptyWrap = document.createElement('div');
        emptyWrap.className = 'flex flex-col items-center justify-center h-full gap-3 text-t-muted font-mono text-xs py-16';
        const lock  = document.createElement('span');
        lock.className = 'text-4xl animate-lockbeat';
        lock.textContent = '🔒';
        const label = document.createElement('span');
        label.textContent = 'Aucun message';
        emptyWrap.appendChild(lock);
        emptyWrap.appendChild(label);
        list.appendChild(emptyWrap);
      }
      return;
    }

    // Insert "load more" button at the top if there are older messages
    const totalLoaded = state.msgSkip + messages.length;
    if (prepend && state.msgTotal > totalLoaded) {
      insertLoadMoreButton(list, true);
    } else if (!prepend && state.msgTotal > messages.length) {
      insertLoadMoreButton(list, true);
    }

    // Save scroll position when prepending
    const prevScrollHeight = list.scrollHeight;

    if (prepend) {
      // Insert new messages before existing ones (after load more btn)
      const anchor = list.querySelector('.msg-row') || null;
      for (const msg of messages) {
        await appendMessage(msg, anchor);
      }
      // Restore scroll position
      list.scrollTop += list.scrollHeight - prevScrollHeight;
    } else {
      for (const msg of messages) await appendMessage(msg);
      scrollBottom();
    }

    state.msgSkip += messages.length;

  } catch (_) {
    if (!prepend) {
      list.innerHTML = '';
      const err = document.createElement('div');
      err.className = 'text-center text-t-red text-xs font-mono py-8';
      err.textContent = 'Erreur de chargement';
      list.appendChild(err);
    }
  } finally {
    state.msgLoading = false;
  }
}

function insertLoadMoreButton(list, atTop) {
  const existing = document.getElementById('loadMoreBtn');
  if (existing) existing.remove();

  const btn = document.createElement('button');
  btn.id        = 'loadMoreBtn';
  btn.className = 'w-full text-center text-t-muted text-xs font-mono py-3 hover:text-t-green transition-colors border-b border-t-border mb-2';
  btn.textContent = '↑ Charger les messages précédents';
  btn.onclick = () => loadOlderMessages();

  if (atTop) list.insertBefore(btn, list.firstChild);
  else       list.appendChild(btn);
}

async function loadOlderMessages() {
  if (!state.selectedContact || state.msgLoading) return;
  await loadMessages(true);
}

function formatMessageTime(isoValue) {
  const date = isoValue ? new Date(isoValue) : new Date();
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Render a decrypted plaintext (which may be a JSON media envelope or plain text/emoji).
 */
function renderPlaintext(bubble, plain) {
  bubble.innerHTML = '';
  if (!plain) {
    bubble.textContent = 'Impossible de déchiffrer';
    return;
  }
  // Try to parse as media envelope
  try {
    const env = JSON.parse(plain);

    if (env.__type === 'image' && env.data) {
      const img = document.createElement('img');
      img.src              = env.data;
      img.alt              = 'Image';
      img.style.cssText    = 'max-width:280px;max-height:280px;border-radius:6px;cursor:pointer;display:block';
      img.onclick          = () => window.open(env.data, '_blank');
      bubble.appendChild(img);
      if (env.caption) {
        const cap = document.createElement('div');
        cap.style.cssText   = 'font-size:0.75em;margin-top:4px;opacity:0.7';
        cap.textContent      = env.caption;
        bubble.appendChild(cap);
      }
      return;
    }

    if (env.__type === 'audio' && env.data) {
      // Wrapper styled
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:220px';

      const icon = document.createElement('span');
      icon.textContent = '🎙️';
      icon.style.fontSize = '1.2em';

      const audio = document.createElement('audio');
      audio.controls    = true;
      audio.src         = env.data;
      audio.style.cssText = 'flex:1;height:32px;accent-color:#00ff87;min-width:0';
      // Custom styling fallback for browsers without accent-color
      audio.setAttribute('controlslist', 'nodownload');

      const dur = document.createElement('span');
      dur.style.cssText = 'font-size:0.7em;opacity:0.6;white-space:nowrap';
      dur.textContent   = env.duration ? formatDuration(env.duration) : '';
      audio.addEventListener('loadedmetadata', () => {
        if (!env.duration && isFinite(audio.duration))
          dur.textContent = formatDuration(Math.round(audio.duration));
      });

      wrap.appendChild(icon);
      wrap.appendChild(audio);
      wrap.appendChild(dur);
      bubble.appendChild(wrap);
      return;
    }
  } catch (_) { /* not JSON — fall through to text */ }

  // Plain text / emoji — preserve line breaks
  bubble.style.whiteSpace = 'pre-wrap';
  bubble.textContent       = plain;
}

async function appendMessage(msg, beforeEl = null) {
  const isMine = msg.sender === state.username;
  const list   = document.getElementById('messagesList');

  const row  = document.createElement('div');
  row.className = `flex msg-row ${isMine ? 'justify-end' : 'justify-start'} animate-fadein group`;
  row.dataset.msgId = msg.id;

  const wrap = document.createElement('div');
  wrap.className = `max-w-[72%] flex flex-col gap-1 ${isMine ? 'items-end' : 'items-start'}`;

  // Delete button (only on own messages, visible on hover)
  if (isMine && msg.id) {
    const delBtn = document.createElement('button');
    delBtn.className = 'hidden group-hover:flex text-t-muted text-[10px] font-mono hover:text-t-red transition-colors px-1 self-end mb-0.5';
    delBtn.textContent = '✕ suppr';
    delBtn.onclick = () => deleteMessage(msg.id, row);
    wrap.appendChild(delBtn);
  }

  const bubble = document.createElement('div');
  bubble.className = `${isMine ? 'msg-sent' : 'msg-recv'} px-4 py-2.5 rounded-lg text-sm font-mono text-t-text leading-relaxed`;
  bubble.style.wordBreak = 'break-word';

  if (msg.plaintext) {
    renderPlaintext(bubble, msg.plaintext);
  } else {
    bubble.textContent = '⏳ déchiffrement...';
  }

  const meta   = document.createElement('div');
  meta.className = 'flex items-center gap-2 text-xs font-mono text-t-muted px-1';

  const icon   = document.createElement('span');
  icon.className   = 'text-t-green/50 text-xs';
  icon.textContent = '🔒';

  const sender = document.createElement('span');
  sender.textContent = msg.sender || 'unknown';

  const sep = document.createElement('span');
  sep.className = 'text-t-border';
  sep.textContent = '|';

  const time = document.createElement('span');
  time.textContent = formatMessageTime(msg.created_at);

  // Read receipt indicator (only on own messages)
  const receipt = document.createElement('span');
  receipt.className  = 'text-[11px] ml-0.5';
  receipt.dataset.receipt = 'true';
  if (isMine) updateReceiptIcon(receipt, msg.status || 'sent');

  meta.appendChild(icon);
  meta.appendChild(sender);
  meta.appendChild(sep);
  meta.appendChild(time);
  if (isMine) meta.appendChild(receipt);

  wrap.appendChild(bubble);
  wrap.appendChild(meta);
  row.appendChild(wrap);

  if (beforeEl) list.insertBefore(row, beforeEl);
  else          list.appendChild(row);

  if (msg.plaintext) return;

  try {
    let peerPublicKey;
    if (isMine) {
      peerPublicKey = await getPubKey(msg.recipient);
    } else {
      peerPublicKey = msg.ephemeral_key || (await getPubKey(msg.sender));
    }
    const plain = await decryptPayload(msg.ciphertext, msg.nonce, peerPublicKey);
    renderPlaintext(bubble, plain);
  } catch (_) {
    bubble.textContent = 'Impossible de déchiffrer';
  }
}

function updateReceiptIcon(el, status) {
  if (!el) return;
  if (status === 'read')      { el.textContent = '✓✓'; el.style.color = '#45d4fa'; el.title = 'Lu'; }
  else if (status === 'delivered') { el.textContent = '✓✓'; el.style.color = '#2a5940'; el.title = 'Reçu'; }
  else                             { el.textContent = '✓';  el.style.color = '#2a5940'; el.title = 'Envoyé'; }
}

function updateReceiptsForIds(ids, status) {
  ids.forEach(id => {
    const row     = document.querySelector(`.msg-row[data-msg-id="${id}"]`);
    const receipt = row?.querySelector('[data-receipt]');
    if (receipt) updateReceiptIcon(receipt, status);
  });
}

async function deleteMessage(id, rowEl) {
  try {
    const res = await fetch(`${API}/messages/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${state.token}` }
    });
    if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); return; }
    if (!res.ok) { showToast('Erreur suppression.', 'error'); return; }
    rowEl.remove();
  } catch (_) { showToast('Erreur réseau.', 'error'); }
}

async function getPubKey(username, forceRefresh = false) {
  if (!forceRefresh && state.pubKeyCache[username]) return state.pubKeyCache[username];
  const res = await fetch(`${API}/keys/${encodeURIComponent(username)}`, {
    headers: { Authorization: `Bearer ${state.token}` }
  });
  if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); throw new Error('UNAUTHORIZED'); }
  if (!res.ok) throw new Error('KEY_NOT_FOUND');
  const data = await res.json();
  state.pubKeyCache[username] = data.public_key;
  return data.public_key;
}

// ── Send text / emoji ─────────────────────────────────────────────────────────
async function sendMessage() {
  const input   = document.getElementById('messageInput');
  const sendBtn = document.getElementById('sendBtn');
  const text    = input.value.trim();

  if (!text || !state.selectedContact) return;
  if (!state.selectedHasKey) { showToast("Ce contact n'a pas de clé publique.", 'error'); return; }

  const draft = text;
  sendBtn.disabled    = true;
  sendBtn.textContent = 'ENVOI...';

  try {
    const recipPub  = await getPubKey(state.selectedContact);
    const encrypted = await encryptPayload(draft, recipPub);
    const res = await fetch(`${API}/messages/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({
        recipient:     state.selectedContact,
        ciphertext:    encrypted.ciphertext,
        nonce:         encrypted.nonce,
        ephemeral_key: state.publicKeyB64
      })
    });
    if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); return; }
    if (!res.ok) { const d = await safeJson(res); showToast(d.detail || 'Erreur envoi.', 'error'); return; }

    input.value       = '';
    input.style.height = '46px';
    await appendMessage({
      sender: state.username, recipient: state.selectedContact,
      ciphertext: encrypted.ciphertext, nonce: encrypted.nonce,
      ephemeral_key: state.publicKeyB64, plaintext: draft,
      created_at: new Date().toISOString()
    });
    scrollBottom();
  } catch (e) {
    if (e?.message === 'KEY_NOT_FOUND')  showToast('Contact sans clé publique.', 'error');
    else if (e?.message !== 'UNAUTHORIZED') showToast('Erreur réseau.', 'error');
  } finally {
    sendBtn.disabled    = !state.selectedHasKey;
    sendBtn.textContent = 'SEND ▶';
  }
}

// ── Send media ────────────────────────────────────────────────────────────────
async function sendMedia(file) {
  if (!state.selectedContact || !state.selectedHasKey) return;
  if (!file || !file.type.startsWith('image/')) {
    showToast('Seules les images sont supportées.', 'error');
    return;
  }

  showToast('Compression et chiffrement...', 'info');

  try {
    const dataURL  = await compressImage(file);
    const envelope = JSON.stringify({ __type: 'image', data: dataURL });
    const recipPub = await getPubKey(state.selectedContact);
    const encrypted = await encryptPayload(envelope, recipPub);

    const res = await fetch(`${API}/messages/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({
        recipient:     state.selectedContact,
        ciphertext:    encrypted.ciphertext,
        nonce:         encrypted.nonce,
        ephemeral_key: state.publicKeyB64
      })
    });
    if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); return; }
    if (!res.ok) { const d = await safeJson(res); showToast(d.detail || 'Erreur envoi.', 'error'); return; }

    await appendMessage({
      sender: state.username, recipient: state.selectedContact,
      ciphertext: encrypted.ciphertext, nonce: encrypted.nonce,
      ephemeral_key: state.publicKeyB64,
      plaintext: envelope,
      created_at: new Date().toISOString()
    });
    scrollBottom();
    showToast('Image envoyée 🔐', 'success');
  } catch (e) {
    showToast(e?.message || 'Erreur image.', 'error');
  }
}

// ── Voice notes ───────────────────────────────────────────────────────────────
const voiceState = { recorder: null, chunks: [], recording: false, startTime: null, timerEl: null, timerId: null };

function formatDuration(secs) {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

async function toggleVoiceRecording() {
  if (voiceState.recording) {
    stopRecording();
  } else {
    await startRecording();
  }
}

async function startRecording() {
  if (!state.selectedContact || !state.selectedHasKey) return;

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (_) {
    showToast('Microphone inaccessible. Vérifie les permissions.', 'error');
    return;
  }

  voiceState.chunks   = [];
  voiceState.startTime = Date.now();
  voiceState.recording = true;

  // Prefer opus/webm, fallback to default
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
      ? 'audio/ogg;codecs=opus'
      : '';

  voiceState.recorder = mimeType
    ? new MediaRecorder(stream, { mimeType })
    : new MediaRecorder(stream);

  voiceState.recorder.ondataavailable = (e) => { if (e.data.size > 0) voiceState.chunks.push(e.data); };
  voiceState.recorder.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    finalizeAndSendAudio();
  };
  voiceState.recorder.start(200);

  // Update button UI
  const btn = document.getElementById('voiceBtn');
  btn.textContent  = '⏹';
  btn.title        = 'Arrêter l\'enregistrement';
  btn.style.color  = '#ff4757';
  btn.style.borderColor = 'rgba(255,71,87,0.5)';

  // Start timer display
  voiceState.timerEl = document.getElementById('voiceTimer');
  if (voiceState.timerEl) voiceState.timerEl.classList.remove('hidden');

  voiceState.timerId = setInterval(() => {
    const elapsed = Math.floor((Date.now() - voiceState.startTime) / 1000);
    if (voiceState.timerEl) voiceState.timerEl.textContent = formatDuration(elapsed);
    // Auto-stop at 2 minutes
    if (elapsed >= 120) stopRecording();
  }, 500);
}

function stopRecording() {
  if (!voiceState.recording || !voiceState.recorder) return;
  clearInterval(voiceState.timerId);
  voiceState.recording = false;
  voiceState.recorder.stop();

  // Reset button
  const btn = document.getElementById('voiceBtn');
  btn.textContent   = '🎙️';
  btn.title         = 'Note vocale';
  btn.style.color   = '';
  btn.style.borderColor = '';

  const timerEl = document.getElementById('voiceTimer');
  if (timerEl) timerEl.classList.add('hidden');
}

async function finalizeAndSendAudio() {
  if (!voiceState.chunks.length) return;

  const duration = Math.round((Date.now() - voiceState.startTime) / 1000);
  const blob     = new Blob(voiceState.chunks, { type: voiceState.recorder.mimeType || 'audio/webm' });
  voiceState.chunks = [];

  if (blob.size > 1_800_000) {
    showToast('Note vocale trop longue (max ~2 min).', 'error');
    return;
  }

  showToast('Chiffrement de la note vocale...', 'info');

  try {
    const arrayBuf = await blob.arrayBuffer();
    const base64   = bytesToBase64(new Uint8Array(arrayBuf));
    const dataURL  = `data:${blob.type};base64,${base64}`;
    const envelope = JSON.stringify({ __type: 'audio', data: dataURL, duration });
    const recipPub = await getPubKey(state.selectedContact);
    const encrypted = await encryptPayload(envelope, recipPub);

    const res = await fetch(`${API}/messages/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({
        recipient:     state.selectedContact,
        ciphertext:    encrypted.ciphertext,
        nonce:         encrypted.nonce,
        ephemeral_key: state.publicKeyB64
      })
    });
    if (isUnauthorized(res)) { showToast('Session expirée.', 'error'); doLogout(); return; }
    if (!res.ok) { const d = await safeJson(res); showToast(d.detail || 'Erreur envoi.', 'error'); return; }

    await appendMessage({
      sender: state.username, recipient: state.selectedContact,
      ciphertext: encrypted.ciphertext, nonce: encrypted.nonce,
      ephemeral_key: state.publicKeyB64,
      plaintext: envelope,
      created_at: new Date().toISOString()
    });
    scrollBottom();
    showToast('Note vocale envoyée 🔐', 'success');
  } catch (e) {
    showToast(e?.message || 'Erreur note vocale.', 'error');
  }
}


function buildEmojiPicker() {
  const picker = document.getElementById('emojiPicker');
  picker.innerHTML = '';
  EMOJI_GROUPS.forEach(group => {
    const groupLabel = document.createElement('div');
    groupLabel.className = 'text-t-faint text-[9px] uppercase tracking-widest px-1 mt-2 mb-1';
    groupLabel.textContent = group.label;
    picker.appendChild(groupLabel);

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-10 gap-0.5';
    group.emojis.forEach(emoji => {
      const btn = document.createElement('button');
      btn.type      = 'button';
      btn.className = 'text-lg hover:bg-t-hover rounded p-0.5 transition-colors leading-none';
      btn.textContent = emoji;
      btn.title       = emoji;
      btn.addEventListener('click', () => {
        const input = document.getElementById('messageInput');
        const pos   = input.selectionStart || input.value.length;
        input.value = input.value.slice(0, pos) + emoji + input.value.slice(pos);
        input.focus();
        input.setSelectionRange(pos + emoji.length, pos + emoji.length);
        autoResize(input);
        toggleEmojiPicker(false);
      });
      grid.appendChild(btn);
    });
    picker.appendChild(grid);
  });
}

function toggleEmojiPicker(forceState) {
  const picker = document.getElementById('emojiPicker');
  const isOpen = forceState !== undefined ? !forceState : !picker.classList.contains('hidden');
  if (isOpen) {
    picker.classList.add('hidden');
    state.emojiPickerOpen = false;
  } else {
    if (!picker.dataset.built) { buildEmojiPicker(); picker.dataset.built = '1'; }
    picker.classList.remove('hidden');
    state.emojiPickerOpen = true;
  }
}

// Close emoji picker on outside click
document.addEventListener('click', (e) => {
  const picker  = document.getElementById('emojiPicker');
  const emojiBtn = document.getElementById('emojiBtn');
  if (picker && !picker.classList.contains('hidden')) {
    if (!picker.contains(e.target) && e.target !== emojiBtn) {
      toggleEmojiPicker(false);
    }
  }
});

// ── Profile modal ─────────────────────────────────────────────────────────────
function openProfileModal() {
  const modal = document.getElementById('profileModal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  // Pre-fill current username
  document.getElementById('profileNewUsername').value = state.username;
  document.getElementById('profileUsernameMsg').textContent = '';
  document.getElementById('profilePasswordMsg').textContent = '';
  document.getElementById('profileAvatarMsg').textContent   = '';

  // Show current avatar in preview
  const preview = document.getElementById('avatarPreview');
  renderAvatar(preview, state.avatar, state.username, 'bg-t-green/80');

  state.profileModalOpen = true;
}

function closeProfileModal() {
  document.getElementById('profileModal').classList.add('hidden');
  document.getElementById('profileModal').classList.remove('flex');
  // Clear password fields
  document.getElementById('profileCurrentPwForUsername').value = '';
  document.getElementById('profileCurrentPw').value            = '';
  document.getElementById('profileNewPw').value                = '';
  state.profileModalOpen = false;
}

async function saveUsername() {
  const msgEl      = document.getElementById('profileUsernameMsg');
  const newUsername = document.getElementById('profileNewUsername').value.trim();
  const pw          = document.getElementById('profileCurrentPwForUsername').value;

  if (!newUsername || !pw) { msgEl.style.color = '#ff4757'; msgEl.textContent = 'Champs requis.'; return; }
  if (newUsername === state.username) { msgEl.style.color = '#ffb347'; msgEl.textContent = 'Même username.'; return; }

  msgEl.textContent = 'Mise à jour...';
  msgEl.style.color = '#ffb347';

  try {
    const res = await fetch(`${API}/profile/username`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ new_username: newUsername, current_password: pw })
    });
    const data = await safeJson(res);
    if (!res.ok) { msgEl.style.color = '#ff4757'; msgEl.textContent = data.detail || 'Erreur.'; return; }

    // Re-key local crypto storage from old username → new username BEFORE overwriting state.username
    const oldName = state.username;
    const newName = data.username;
    if (oldName && newName && oldName !== newName) {
      const pv = localStorage.getItem(`privkey_${oldName}`);
      const pu = localStorage.getItem(`pubkey_${oldName}`);
      if (pv && !localStorage.getItem(`privkey_${newName}`)) {
        localStorage.setItem(`privkey_${newName}`, pv);
      }
      if (pu && !localStorage.getItem(`pubkey_${newName}`)) {
        localStorage.setItem(`pubkey_${newName}`, pu);
      }
      localStorage.removeItem(`privkey_${oldName}`);
      localStorage.removeItem(`pubkey_${oldName}`);
    }

    // Update state with new token + username
    state.token    = data.access_token;
    state.username = newName;
    localStorage.setItem('token',    state.token);
    localStorage.setItem('username', state.username);

    document.getElementById('currentUserLabel').textContent = state.username;
    msgEl.style.color = '#00ff87';
    msgEl.textContent = 'Username mis à jour !';
    document.getElementById('profileCurrentPwForUsername').value = '';

    // Refresh contacts
    await loadContacts();
  } catch (_) { msgEl.style.color = '#ff4757'; msgEl.textContent = 'Erreur réseau.'; }
}

async function savePassword() {
  const msgEl     = document.getElementById('profilePasswordMsg');
  const currentPw = document.getElementById('profileCurrentPw').value;
  const newPw     = document.getElementById('profileNewPw').value;

  if (!currentPw || !newPw) { msgEl.style.color = '#ff4757'; msgEl.textContent = 'Champs requis.'; return; }
  if (newPw.length < 6)     { msgEl.style.color = '#ff4757'; msgEl.textContent = 'Minimum 6 caractères.'; return; }

  msgEl.textContent = 'Mise à jour...';
  msgEl.style.color = '#ffb347';

  try {
    const res = await fetch(`${API}/profile/password`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ current_password: currentPw, new_password: newPw })
    });
    const data = await safeJson(res);
    if (!res.ok) { msgEl.style.color = '#ff4757'; msgEl.textContent = data.detail || 'Erreur.'; return; }

    msgEl.style.color = '#00ff87';
    msgEl.textContent = 'Mot de passe mis à jour !';
    document.getElementById('profileCurrentPw').value = '';
    document.getElementById('profileNewPw').value     = '';
  } catch (_) { msgEl.style.color = '#ff4757'; msgEl.textContent = 'Erreur réseau.'; }
}

async function saveAvatar(avatarValue) {
  const msgEl = document.getElementById('profileAvatarMsg');
  msgEl.textContent = 'Enregistrement...';
  msgEl.style.color = '#ffb347';

  try {
    const res = await fetch(`${API}/profile/avatar`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ avatar: avatarValue })
    });
    const data = await safeJson(res);
    if (!res.ok) { msgEl.style.color = '#ff4757'; msgEl.textContent = data.detail || 'Erreur.'; return; }

    state.avatar = data.avatar;
    localStorage.setItem('avatar', state.avatar);

    // Update topbar + preview
    const topAvatar = document.getElementById('topbarAvatar');
    if (topAvatar) renderAvatar(topAvatar, state.avatar, state.username, 'bg-t-green/80');
    const preview = document.getElementById('avatarPreview');
    if (preview) renderAvatar(preview, state.avatar, state.username, 'bg-t-green/80');

    msgEl.style.color = '#00ff87';
    msgEl.textContent = 'Avatar mis à jour !';
  } catch (_) { msgEl.style.color = '#ff4757'; msgEl.textContent = 'Erreur réseau.'; }
}

function handleAvatarImageUpload(file) {
  if (!file || !file.type.startsWith('image/')) { showToast('Image invalide.', 'error'); return; }
  compressImage(file).then(dataURL => {
    // Show preview immediately
    const preview = document.getElementById('avatarPreview');
    renderAvatar(preview, dataURL, state.username, 'bg-t-green/80');
    saveAvatar(dataURL);
  }).catch(e => showToast(e.message || 'Erreur image.', 'error'));
}

function pickAvatarEmoji(emoji) {
  const preview = document.getElementById('avatarPreview');
  renderAvatar(preview, emoji, state.username, 'bg-t-green/80');
  saveAvatar(emoji);
}

// Build the avatar emoji picker in the profile modal
function buildAvatarEmojiPicker() {
  const container = document.getElementById('avatarEmojiPicker');
  if (container.dataset.built) return;
  container.dataset.built = '1';
  container.innerHTML = '';

  const allEmojis = ['😀','😎','🥳','🤩','😍','🧑‍💻','👾','🤖','🦊','🐱','🦁','🐺','🦄','🐸','🐼',
    '🌟','⚡','🔥','❄️','🌈','🎯','🚀','💎','🏆','🎮','🎵','📸','🍕','☕','🎁'];
  const grid = document.createElement('div');
  grid.className = 'grid grid-cols-10 gap-1';
  allEmojis.forEach(emoji => {
    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'text-xl hover:bg-t-hover rounded p-0.5 transition-colors leading-none border border-transparent hover:border-t-green/30';
    btn.textContent = emoji;
    btn.title       = emoji;
    btn.addEventListener('click', () => pickAvatarEmoji(emoji));
    grid.appendChild(btn);
  });
  container.appendChild(grid);
}

// ── WebSocket ─────────────────────────────────────────────────────────────────
// Exponential backoff with hard cap, validates token before reconnect.
let _wsBackoff = 3000;        // current delay
const _WS_BACKOFF_MAX = 60000; // cap at 60s
let _wsConsecutiveFails = 0;

async function connectWebSocket() {
  if (!state.token) return;
  resetWsState();
  if (state.ws) { try { state.wsManualClose = true; state.ws.close(); } catch (_) {} }
  state.wsManualClose = false;

  // Pre-validate token to avoid hammering with 403s when SECRET_KEY changed server-side
  try {
    const ping = await fetch(`${API}/profile/me`, {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (ping.status === 401) {
      showToast('Session invalide — déconnexion.', 'error');
      doLogout();
      return;
    }
    if (!ping.ok) {
      // server reachable but error — back off and retry
      _wsConsecutiveFails++;
      _wsBackoff = Math.min(_wsBackoff * 2, _WS_BACKOFF_MAX);
      state.wsReconnectTimer = setTimeout(connectWebSocket, _wsBackoff);
      return;
    }
  } catch (_) {
    // network down — back off
    _wsBackoff = Math.min(_wsBackoff * 2, _WS_BACKOFF_MAX);
    state.wsReconnectTimer = setTimeout(connectWebSocket, _wsBackoff);
    return;
  }

  try {
    state.ws = new WebSocket(`${WS_API}/ws/${state.token}`);
    state.ws.onopen = () => {
      _wsBackoff = 3000;            // reset backoff on success
      _wsConsecutiveFails = 0;
      state.wsPingTimer = setInterval(() => {
        if (state.ws && state.ws.readyState === WebSocket.OPEN)
          state.ws.send(JSON.stringify({ type: 'ping' }));
      }, 25000);
    };
    state.ws.onmessage = async (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch (_) { return; }
      if (data.type === 'pong') return;

      if (data.type === 'new_message') {
        if (data.sender === state.selectedContact) {
          // Clear typing indicator for this sender
          hideTyping(data.sender);
          const list = document.getElementById('messagesList');
          const wasNearBottom = list ? isNearBottom(list) : true;
          await appendMessage(data);
          if (wasNearBottom) scrollBottom(); else showScrollButton();
          // Mark as read immediately since the chat is open
          if (state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify({ type: 'read', sender: data.sender }));
          }
        } else {
          // Increment unread count and re-render sidebar badges
          state.unreadCounts[data.sender] = (state.unreadCounts[data.sender] || 0) + 1;
          renderContacts(state.contacts);
          showToast(`💬 ${data.sender}`, 'info');
          triggerBrowserNotif(data.sender);
          playNotificationSound();
        }
      }

      else if (data.type === 'typing') {
        if (data.sender === state.selectedContact) {
          showTyping(data.sender);
        }
      }

      else if (data.type === 'read') {
        // Our messages were read by data.reader
        if (Array.isArray(data.ids)) updateReceiptsForIds(data.ids, 'read');
      }

      else if (data.type === 'bulk_delivered') {
        // All our sent messages to this recipient are now delivered
        if (data.recipient === state.selectedContact) {
          document.querySelectorAll('.msg-row').forEach(row => {
            const receipt = row.querySelector('[data-receipt]');
            if (receipt && receipt.textContent === '✓') updateReceiptIcon(receipt, 'delivered');
          });
        }
      }

      else if (data.type === 'message_deleted') {
        const row = document.querySelector(`.msg-row[data-msg-id="${data.id}"]`);
        if (row) row.remove();
      }
    };
    state.ws.onclose = () => {
      resetWsState();
      if (state.wsManualClose) return;
      _wsConsecutiveFails++;
      _wsBackoff = Math.min(_wsBackoff * 2, _WS_BACKOFF_MAX);
      state.wsReconnectTimer = setTimeout(connectWebSocket, _wsBackoff);
    };
    state.ws.onerror = () => { if (state.ws) state.ws.close(); };
  } catch (_) {
    _wsBackoff = Math.min(_wsBackoff * 2, _WS_BACKOFF_MAX);
    state.wsReconnectTimer = setTimeout(connectWebSocket, _wsBackoff);
  }
}

// ── Typing indicator ─────────────────────────────────────────────────────────
function showTyping(sender) {
  let el = document.getElementById('typingIndicator');
  if (!el) {
    el = document.createElement('div');
    el.id        = 'typingIndicator';
    el.className = 'flex items-center gap-2 px-5 py-1.5 text-t-muted text-xs font-mono animate-fadein';
    el.innerHTML = `<span class="flex gap-0.5">${'<span class="w-1 h-1 bg-t-muted rounded-full animate-bounce" style="animation-delay:0ms"></span><span class="w-1 h-1 bg-t-muted rounded-full animate-bounce" style="animation-delay:150ms"></span><span class="w-1 h-1 bg-t-muted rounded-full animate-bounce" style="animation-delay:300ms"></span>'.repeat(1)}</span><span id="typingLabel"></span>`;
    const chatView = document.getElementById('chatView');
    const inputBar  = chatView?.querySelector('.px-4.py-3.border-t');
    if (inputBar) chatView.insertBefore(el, inputBar);
  }
  document.getElementById('typingLabel').textContent = `${sender} est en train d'écrire…`;

  // Clear any previous auto-hide timer
  if (state.typingVisible[sender]) clearTimeout(state.typingVisible[sender]);
  state.typingVisible[sender] = setTimeout(() => hideTyping(sender), 4000);
}

function hideTyping(sender) {
  if (state.typingVisible[sender]) {
    clearTimeout(state.typingVisible[sender]);
    delete state.typingVisible[sender];
  }
  // Only hide if no one else is typing
  if (Object.keys(state.typingVisible).length === 0) {
    document.getElementById('typingIndicator')?.remove();
  }
}

// Send typing event to backend (debounced)
function onMessageInput() {
  autoResize(document.getElementById('messageInput'));
  if (!state.selectedContact || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  clearTimeout(state.typingTimer);
  state.ws.send(JSON.stringify({ type: 'typing', recipient: state.selectedContact }));
  // Don't spam — wait 2s before sending again
  state.typingTimer = setTimeout(() => { state.typingTimer = null; }, 2000);
}

// ── Browser notifications ─────────────────────────────────────────────────────
function triggerBrowserNotif(sender) {
  if (document.visibilityState === 'visible') return;          // tab is focused, skip
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    new Notification(`SecureChat — ${sender}`, {
      body: '🔐 Nouveau message chiffré',
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text y="28" font-size="28">🔐</text></svg>',
      tag:  `securechat-${sender}`,   // replaces previous notif from same sender
      silent: false,
    });
  } catch (_) { /* notifications not supported */ }
}

// Lightweight beep via WebAudio — no asset needed
let _audioCtx = null;
function playNotificationSound() {
  try {
    if (document.visibilityState === 'visible' && state.selectedContact) return;
    if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const ctx  = _audioCtx;
    const osc  = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
  } catch (_) { /* audio blocked */ }
}

// ── Scroll helpers ────────────────────────────────────────────────────────────
function scrollBottom() {
  const list = document.getElementById('messagesList');
  if (!list) return;
  list.scrollTop = list.scrollHeight;
  hideScrollButton();
}

function isNearBottom(el, threshold = 80) {
  return el.scrollHeight - (el.scrollTop + el.clientHeight) < threshold;
}

function showScrollButton() {
  document.getElementById('scrollDownBtn')?.classList.remove('hidden');
}
function hideScrollButton() {
  document.getElementById('scrollDownBtn')?.classList.add('hidden');
}

function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
}

// ── Bootstrap: wire forms + initial route ─────────────────────────────────────
function bootAuth() {
  // Form submit handlers
  document.getElementById('loginForm')?.addEventListener('submit', handleLoginSubmit);
  document.getElementById('registerForm')?.addEventListener('submit', handleRegisterSubmit);

  // Show/hide password toggles
  document.querySelectorAll('[data-toggle-password]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = document.getElementById(targetId);
      if (!input) return;
      const isPw = input.type === 'password';
      input.type = isPw ? 'text' : 'password';
      btn.textContent = isPw ? '🙈' : '👁';
    });
  });

  // Live password strength on register
  const pwIn = document.getElementById('regPassword');
  if (pwIn) {
    pwIn.addEventListener('input', () => {
      const { score, label, color } = passwordStrength(pwIn.value);
      const bar = document.getElementById('pwStrengthBar');
      const lbl = document.getElementById('pwStrengthLabel');
      if (bar) {
        bar.style.width = `${score}%`;
        bar.style.background = color;
      }
      if (lbl) {
        lbl.textContent = label;
        lbl.style.color = color;
      }
    });
  }

  // Clear field errors on input
  ['loginUsername','loginPassword','regUsername','regPassword','regPasswordConfirm']
    .forEach(id => {
      document.getElementById(id)?.addEventListener('input', () => setFieldError(id, ''));
    });
}

// ── Auto-login + initial route ────────────────────────────────────────────────
bootAuth();
const _initialHash = (window.location.hash || '#home').slice(1);

if (state.token && state.username) {
  // Has session → boot the app, route to #app
  initCrypto()
    .then(() => { showApp(); navigate('app'); })
    .catch(() => doLogout());
} else {
  // No session → route to whatever the URL says (default home)
  navigate(VIEWS.includes(_initialHash) ? _initialHash : 'home');
}

// ── Global exports ────────────────────────────────────────────────────────────
Object.assign(window, {
  navigate, doLogout,
  handleLoginSubmit, handleRegisterSubmit,
  loadContacts, filterContacts,
  sendMessage, autoResize, sendMedia,
  onMessageInput,
  toggleEmojiPicker, toggleVoiceRecording,
  openProfileModal, closeProfileModal,
  saveUsername, savePassword,
  handleAvatarImageUpload, buildAvatarEmojiPicker, pickAvatarEmoji,
  scrollBottom,
});

// Mobile sidebar toggle
function toggleSidebar(force) {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  if (!sidebar) return;
  const wantOpen = (typeof force === 'boolean') ? force : sidebar.classList.contains('-translate-x-full');
  if (wantOpen) {
    sidebar.classList.remove('-translate-x-full');
    sidebar.classList.add('translate-x-0');
    overlay?.classList.remove('hidden');
  } else {
    sidebar.classList.add('-translate-x-full');
    sidebar.classList.remove('translate-x-0');
    overlay?.classList.add('hidden');
  }
}
window.toggleSidebar = toggleSidebar;

// Close profile modal on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const modal = document.getElementById('profileModal');
    if (modal && !modal.classList.contains('hidden')) closeProfileModal();
  }
});
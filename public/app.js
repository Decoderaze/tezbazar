/* ============================================================
   Anonim Söhbət — client
   ============================================================ */

/* ------ Theme ------ */
const THEME_KEY = 'anon_chat_theme';

function applyTheme(theme) {
  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const icon = theme === 'light' ? '🌙' : '☀️';
  document.querySelectorAll('.theme-toggle').forEach(btn => btn.textContent = icon);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'light' ? 'dark' : 'light';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}

// Load saved theme on startup
applyTheme(localStorage.getItem(THEME_KEY) || 'dark');

const SESSION_KEY = 'anon_chat_sid';

// DOM refs
const $ = (id) => document.getElementById(id);

const screens = {
  home:    $('screen-home'),
  waiting: $('screen-waiting'),
  chat:    $('screen-chat'),
};
const modalAge     = $('modal-age');
const onlineNum    = $('online-num');
const msgList      = $('msg-list');
const msgInput     = $('msg-input');
const emojiPanel   = $('emoji-panel');
const peerDot      = $('peer-dot');
const toastEl      = $('toast');
const btnEmojiTgl  = $('btn-emoji-toggle');
const footerNormal = $('footer-normal');
const footerEnded  = $('footer-ended');
const endedOnline  = $('ended-online-num');

let currentScreen  = 'home';
let emojiOpen      = false;
let toastTimer     = null;
let sessionId      = localStorage.getItem(SESSION_KEY);
let typingTimer    = null;
let isTyping       = false;
let typingEl       = null; // DOM-элемент индикатора

/* ------ Socket ------ */
const socket = io({
  reconnection: true,
  reconnectionDelay: 500,
  reconnectionAttempts: Infinity,
});

/* ------ Screen navigation ------ */
function showScreen(name) {
  Object.values(screens).forEach(s => s.classList.add('hidden'));
  screens[name].classList.remove('hidden');
  currentScreen = name;

  if (name === 'chat') {
    msgInput.focus();
  }
}

function openModal()  { modalAge.classList.remove('hidden'); }
function closeModal() { modalAge.classList.add('hidden');    }

/* ------ Toast ------ */
function toast(msg, dur = 2800) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), dur);
}

/* ------ Messages ------ */
function formatTime(ts) {
  const d = new Date(ts || Date.now());
  return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
}

function addMsg(text, side, ts) {
  const div = document.createElement('div');
  div.className = `msg-bubble ${side}`;

  const textNode = document.createTextNode(text);
  div.appendChild(textNode);

  const time = document.createElement('span');
  time.className = 'msg-time';
  time.textContent = formatTime(ts);
  div.appendChild(time);

  msgList.appendChild(div);
  scrollBottom();
}

function addSystemMsg(text, end = false) {
  const div = document.createElement('div');
  div.className = 'msg-system' + (end ? ' msg-system--end' : '');
  div.textContent = text;
  msgList.appendChild(div);
  scrollBottom();
}

function clearMessages() { msgList.innerHTML = ''; typingEl = null; }

function showEndedFooter() {
  setEmojiPanel(false);
  footerNormal.classList.add('hidden');
  footerEnded.classList.remove('hidden');
}

function showNormalFooter() {
  footerEnded.classList.add('hidden');
  footerNormal.classList.remove('hidden');
}

function showTyping() {
  if (typingEl) return;
  typingEl = document.createElement('div');
  typingEl.className = 'typing-bubble';
  typingEl.innerHTML = '<span></span><span></span><span></span>';
  msgList.appendChild(typingEl);
  scrollBottom();
}

function hideTyping() {
  if (typingEl) { typingEl.remove(); typingEl = null; }
}

function scrollBottom() {
  requestAnimationFrame(() => {
    msgList.scrollTop = msgList.scrollHeight;
  });
}

/* ------ Send ------ */
function sendMessage() {
  const text = msgInput.value.trim();
  if (!text || currentScreen !== 'chat') return;
  addMsg(text, 'me', Date.now());
  socket.emit('sendMessage', { text });
  sounds.send();
  msgInput.value = '';
  msgInput.focus();
  // Сбрасываем typing-статус
  clearTimeout(typingTimer);
  if (isTyping) {
    isTyping = false;
    socket.emit('stopTyping');
  }
}

/* ------ Emoji panel ------ */
const EMOJIS = [
  '😀','😁','😂','🤣','😃','😄','😅','😆','😊','😋',
  '😎','🥰','😍','😘','🥲','😏','😒','🙄','😤','😭',
  '😢','😱','😨','😰','🤔','🤭','🤗','🙏','👍','👎',
  '👏','🤝','💪','✌️','❤️','🧡','💛','💚','💙','💜',
  '💔','❤️‍🔥','💯','✨','🔥','🌹','🌺','🍀','⭐','🌈',
  '🎉','🎊','🥳','🤩','😴','🥱','😪','😬','🙃','🫠',
  '🤑','😵','🤪','🥴','🫡','🫶','🤌','🫰','👀','💭',
  '🗣️','💬','❓','❗','🚀','💎','👑','🫂','🌙','☀️',
];

function initEmojiPanel() {
  EMOJIS.forEach(emoji => {
    const btn = document.createElement('button');
    btn.textContent = emoji;
    btn.setAttribute('aria-label', emoji);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const start = msgInput.selectionStart ?? msgInput.value.length;
      const end   = msgInput.selectionEnd   ?? msgInput.value.length;
      const val   = msgInput.value;
      msgInput.value = val.slice(0, start) + emoji + val.slice(end);
      const pos = start + emoji.length;
      msgInput.setSelectionRange(pos, pos);
      msgInput.focus();
    });
    emojiPanel.appendChild(btn);
  });
}

function setEmojiPanel(open) {
  emojiOpen = open;
  emojiPanel.classList.toggle('hidden', !open);
  btnEmojiTgl.setAttribute('aria-expanded', String(open));
  if (open) scrollBottom();
}

/* ============================================================
   SOCKET EVENTS
   ============================================================ */

socket.on('connect', () => {
  socket.emit('register', sessionId);
});

socket.on('registered', (id) => {
  sessionId = id;
  localStorage.setItem(SESSION_KEY, id);
  showScreen('home');
});

socket.on('reconnected', ({ status, history }) => {
  if (status === 'in_chat') {
    showScreen('chat');
    if (history && history.length > 0) {
      history.forEach(m => addMsg(m.text, m.fromSelf ? 'me' : 'them', m.ts));
      addSystemMsg('— səhifə yeniləndi —');
    }
    addSystemMsg('Yenidən qoşuldunuz.');
    peerDot.classList.remove('away');
  } else if (status === 'waiting') {
    showScreen('waiting');
  } else {
    showScreen('home');
  }
});

socket.on('onlineCount', (n) => {
  onlineNum.textContent = n;
  endedOnline.textContent = n;
});

socket.on('waiting', () => {
  showScreen('waiting');
});

socket.on('matched', () => {
  clearMessages();
  showScreen('chat');
  showNormalFooter();
  peerDot.classList.remove('away');
  addSystemMsg('Həmsöhbət tapıldı! 👋 Salam deyin.');
  sounds.start();
});

socket.on('message', ({ text, ts }) => {
  hideTyping();
  addMsg(text, 'them', ts);
  sounds.receive();
});

socket.on('chatEnded', () => {
  hideTyping();
  peerDot.classList.add('away');
  addSystemMsg('🚪 Həmsöhbət söhbəti bitirdi.', true);
  sounds.end();
  showEndedFooter();
});

socket.on('partnerTyping',     () => showTyping());
socket.on('partnerStopTyping', () => hideTyping());

socket.on('partnerDisconnected', () => {
  hideTyping();
  peerDot.classList.add('away');
  addSystemMsg('Həmsöhbət əlaqəni kəsdi, yenidən qoşulmağa çalışır…');
});

socket.on('partnerReconnected', () => {
  peerDot.classList.remove('away');
  addSystemMsg('Həmsöhbət yenidən qoşuldu.');
});

socket.on('disconnect', () => {
  if (currentScreen === 'chat') {
    toast('Əlaqə kəsildi, yenidən qoşulunur…');
  }
});

socket.on('connect_error', () => {
  toast('Server ilə əlaqə qurulmadı.');
});

/* ============================================================
   UI EVENTS
   ============================================================ */

document.querySelectorAll('.theme-toggle').forEach(btn => btn.addEventListener('click', toggleTheme));

$('btn-start').addEventListener('click', openModal);

$('btn-age-yes').addEventListener('click', () => {
  closeModal();
  socket.emit('findPartner');
});

$('btn-age-no').addEventListener('click', () => {
  closeModal();
  showScreen('home');
});

// Close modal by clicking backdrop
$('modal-age').querySelector('.modal-backdrop').addEventListener('click', () => {
  closeModal();
});

$('btn-new-chat').addEventListener('click', () => {
  socket.emit('findPartner');
  showScreen('waiting');
});

$('btn-cancel-wait').addEventListener('click', () => {
  socket.emit('cancelWaiting');
  showScreen('home');
});

$('btn-end').addEventListener('click', () => {
  socket.emit('endChat');
  sounds.end();
  showEndedFooter();
  peerDot.classList.add('away');
  addSystemMsg('🚪 Siz söhbəti bitirdiniz.', true);
});

$('btn-send').addEventListener('click', sendMessage);

msgInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

msgInput.addEventListener('input', () => {
  if (currentScreen !== 'chat') return;
  if (!isTyping) {
    isTyping = true;
    socket.emit('typing');
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    isTyping = false;
    socket.emit('stopTyping');
  }, 2000);
});

btnEmojiTgl.addEventListener('click', (e) => {
  e.stopPropagation();
  setEmojiPanel(!emojiOpen);
});

// Close emoji panel when tapping outside
document.addEventListener('click', (e) => {
  if (emojiOpen && !emojiPanel.contains(e.target) && e.target !== btnEmojiTgl) {
    setEmojiPanel(false);
  }
});

// Keyboard resize → scroll to bottom
window.addEventListener('resize', () => {
  if (currentScreen === 'chat') scrollBottom();
});

// Warn before leaving chat (desktop browsers)
window.addEventListener('beforeunload', (e) => {
  if (currentScreen === 'chat') {
    e.preventDefault();
    e.returnValue = 'Söhbət davam edir. Çıxmaq istədiyinizdən əminsiniz?';
  }
});

// On mobile, pagehide fires more reliably than beforeunload
// We do NOT end the session on pagehide so refresh restores the chat
// Session is kept alive on server for 60 s

/* ------ Init ------ */
initEmojiPanel();

/* ------ Mobile keyboard: resize #app to visual viewport height ------ */
const appEl = document.getElementById('app');
function syncViewport() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  appEl.style.height = h + 'px';
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewport);
  window.visualViewport.addEventListener('scroll', syncViewport);
}
syncViewport();

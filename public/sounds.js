/* Web Audio sound effects — no external files needed */

const AudioCtx = window.AudioContext || window.webkitAudioContext;
let _ctx = null;

function ac() {
  if (!_ctx) _ctx = new AudioCtx();
  if (_ctx.state === 'suspended') _ctx.resume();
  return _ctx;
}

function tone(freq, startAt, dur, vol = 0.22, type = 'sine') {
  const c = ac();
  const o = c.createOscillator();
  const g = c.createGain();
  o.connect(g);
  g.connect(c.destination);
  o.type = type;
  o.frequency.setValueAtTime(freq, startAt);
  g.gain.setValueAtTime(0.001, startAt);
  g.gain.linearRampToValueAtTime(vol, startAt + 0.012);
  g.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
  o.start(startAt);
  o.stop(startAt + dur + 0.02);
}

const sounds = {

  // Начало беседы — восходящее трезвучие (C5 → E5 → G5)
  start() {
    const t = ac().currentTime;
    tone(523, t,        0.18, 0.22);
    tone(659, t + 0.11, 0.18, 0.22);
    tone(784, t + 0.22, 0.30, 0.18);
  },

  // Окончание сессии — нисходящие два тона (G4 → Eb4)
  end() {
    const t = ac().currentTime;
    tone(392, t,        0.20, 0.18);
    tone(311, t + 0.14, 0.32, 0.14);
  },

  // Отправка — мягкий короткий «вжух»
  send() {
    const c = ac();
    const t = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.connect(g);
    g.connect(c.destination);
    o.type = 'sine';
    o.frequency.setValueAtTime(680, t);
    o.frequency.exponentialRampToValueAtTime(320, t + 0.09);
    g.gain.setValueAtTime(0.13, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.start(t);
    o.stop(t + 0.10);
  },

  // Принятие сообщения — двойной мягкий пинг (C6 → E6)
  receive() {
    const t = ac().currentTime;
    tone(1047, t,        0.10, 0.16);
    tone(1319, t + 0.09, 0.20, 0.11);
  },
};

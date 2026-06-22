const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');

// ── Crash guard: log errors but never let them kill the process ──────────────
process.on('uncaughtException',  (err) => console.error('[uncaughtException]',  err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { pingTimeout: 30000, pingInterval: 10000 });

app.use(express.static('public'));

// ── State ────────────────────────────────────────────────────────────────────
// sessionId → { socketId, partnerId, roomId, status }
// status: 'online' | 'waiting' | 'in_chat' | 'disconnected'
const sessions      = new Map();
const waitingQueue  = [];
const socketToSid   = new Map();
const cleanupTimers = new Map();
const roomHistory   = new Map(); // roomId -> [{text, senderSid}]

const MAX_HISTORY   = 200; // сообщений на комнату

// ── Helpers ──────────────────────────────────────────────────────────────────
function newId() { return crypto.randomUUID(); }

function activeCount() {
  let n = 0;
  for (const s of sessions.values()) if (s.status !== 'disconnected') n++;
  return n;
}

function broadcastCount() { io.emit('onlineCount', activeCount()); }

function endChatForSession(sid) {
  const session = sessions.get(sid);
  if (!session) return;

  const { partnerId, roomId } = session;
  session.partnerId = null;
  session.roomId    = null;
  if (session.status !== 'disconnected') session.status = 'online';

  if (partnerId) {
    const partner = sessions.get(partnerId);
    if (partner) {
      const ps = io.sockets.sockets.get(partner.socketId);
      partner.partnerId = null;
      partner.roomId    = null;
      if (partner.status !== 'disconnected') partner.status = 'online';
      if (ps) {
        if (roomId) ps.leave(roomId);
        ps.emit('chatEnded');
      }
    }
  }

  const mySocket = io.sockets.sockets.get(session.socketId);
  if (mySocket && roomId) mySocket.leave(roomId);

  // История больше не нужна
  if (roomId) roomHistory.delete(roomId);
}

// Wraps a socket handler so any thrown error is logged, not propagated
function safe(fn) {
  return (...args) => {
    try { fn(...args); }
    catch (e) { console.error('[socket handler error]', e); }
  };
}

// ── Socket logic ─────────────────────────────────────────────────────────────
io.on('connection', (socket) => {

  // ── register ───────────────────────────────────────────────────────────────
  socket.on('register', safe((existingId) => {
    let sid = existingId;

    if (sid && sessions.has(sid)) {
      // ── Reconnection ──
      const session    = sessions.get(sid);
      const oldSocketId = session.socketId;

      if (cleanupTimers.has(sid)) {
        clearTimeout(cleanupTimers.get(sid));
        cleanupTimers.delete(sid);
      }

      if (oldSocketId && oldSocketId !== socket.id) {
        socketToSid.delete(oldSocketId);
      }
      session.socketId = socket.id;
      socketToSid.set(socket.id, sid);

      if (session.partnerId && session.roomId) {
        session.status = 'in_chat';
        socket.join(session.roomId);
        const partner = sessions.get(session.partnerId);
        if (partner && partner.status !== 'disconnected') {
          io.to(partner.socketId).emit('partnerReconnected');
        }
        const history = (roomHistory.get(session.roomId) || []).map(m => ({
          text:     m.text,
          fromSelf: m.senderSid === sid,
          ts:       m.ts,
        }));
        socket.emit('reconnected', { status: 'in_chat', sessionId: sid, history });
      } else {
        session.status    = 'online';
        session.partnerId = null;
        session.roomId    = null;
        socket.emit('reconnected', { status: 'idle', sessionId: sid });
      }
    } else {
      // ── New session ──
      sid = newId();
      sessions.set(sid, { socketId: socket.id, partnerId: null, roomId: null, status: 'online' });
      socketToSid.set(socket.id, sid);
      socket.emit('registered', sid);
    }

    broadcastCount();
  }));

  // ── findPartner ────────────────────────────────────────────────────────────
  socket.on('findPartner', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || session.partnerId) return;

    const qi = waitingQueue.indexOf(sid);
    if (qi !== -1) waitingQueue.splice(qi, 1);

    let partnerSid = null;
    while (waitingQueue.length > 0) {
      const candidate = waitingQueue.shift();
      const cs = sessions.get(candidate);
      if (candidate !== sid && cs && cs.status === 'waiting') {
        partnerSid = candidate;
        break;
      }
    }

    if (partnerSid) {
      const partnerSession = sessions.get(partnerSid);
      const roomId = newId();

      session.partnerId       = partnerSid;
      session.roomId          = roomId;
      session.status          = 'in_chat';
      partnerSession.partnerId = sid;
      partnerSession.roomId   = roomId;
      partnerSession.status   = 'in_chat';

      socket.join(roomId);
      const partnerSocket = io.sockets.sockets.get(partnerSession.socketId);
      if (partnerSocket) {
        partnerSocket.join(roomId);
        partnerSocket.emit('matched');
      }
      socket.emit('matched');
    } else {
      session.status = 'waiting';
      waitingQueue.push(sid);
      socket.emit('waiting');
    }
  }));

  // ── sendMessage ────────────────────────────────────────────────────────────
  socket.on('sendMessage', safe((payload) => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || !session.partnerId || !session.roomId) return;

    // Accept both { text } object and plain string; guard against null/undefined
    const raw = (payload && typeof payload === 'object') ? payload.text : payload;
    if (raw == null) return;
    const clean = String(raw).slice(0, 1024);
    if (!clean.trim()) return;

    // Сохраняем в историю комнаты
    const msgs = roomHistory.get(session.roomId) || [];
    const ts = Date.now();
    msgs.push({ text: clean, senderSid: sid, ts });
    if (msgs.length > MAX_HISTORY) msgs.shift();
    roomHistory.set(session.roomId, msgs);

    socket.to(session.roomId).emit('message', { text: clean, ts });
  }));

  // ── typing ─────────────────────────────────────────────────────────────────
  socket.on('typing', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || !session.partnerId) return;
    const partner = sessions.get(session.partnerId);
    if (partner) io.to(partner.socketId).emit('partnerTyping');
  }));

  socket.on('stopTyping', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || !session.partnerId) return;
    const partner = sessions.get(session.partnerId);
    if (partner) io.to(partner.socketId).emit('partnerStopTyping');
  }));

  // ── endChat ────────────────────────────────────────────────────────────────
  socket.on('endChat', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (sid) endChatForSession(sid);
  }));

  // ── cancelWaiting ──────────────────────────────────────────────────────────
  socket.on('cancelWaiting', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session) return;
    const qi = waitingQueue.indexOf(sid);
    if (qi !== -1) waitingQueue.splice(qi, 1);
    session.status = 'online';
  }));

  // ── disconnect ─────────────────────────────────────────────────────────────
  socket.on('disconnect', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    socketToSid.delete(socket.id);

    const session = sessions.get(sid);
    if (!session) return;

    const qi = waitingQueue.indexOf(sid);
    if (qi !== -1) waitingQueue.splice(qi, 1);

    const wasInChat = !!session.partnerId;
    session.status  = 'disconnected';

    if (wasInChat) {
      const partner = sessions.get(session.partnerId);
      if (partner) {
        const ps = io.sockets.sockets.get(partner.socketId);
        if (ps) ps.emit('partnerDisconnected');
      }
    }

    // Delete session if not reconnected within 60 s
    const timer = setTimeout(() => {
      const s = sessions.get(sid);
      if (s && s.status === 'disconnected') {
        endChatForSession(sid);
        sessions.delete(sid);
        cleanupTimers.delete(sid);
        broadcastCount();
      }
    }, 60_000);
    cleanupTimers.set(sid, timer);

    broadcastCount();
  }));

});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`Anonim chat → http://localhost:${PORT}`));

const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');

process.on('uncaughtException',  (err) => console.error('[uncaughtException]',  err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { pingTimeout: 30000, pingInterval: 10000 });

app.use(express.static('public'));

// ── State ────────────────────────────────────────────────────────────────────
const sessions      = new Map(); // sid → { socketId, partnerId, roomId, status, topicId, isTopicOwner }
const waitingQueue  = [];
const socketToSid   = new Map();
const cleanupTimers = new Map();
const roomHistory   = new Map();
const topics        = new Map(); // topicId → { text, ownerSid }

const MAX_HISTORY = 200;

// ── Helpers ──────────────────────────────────────────────────────────────────
function newId() { return crypto.randomUUID(); }

function activeCount() {
  let n = 0;
  for (const s of sessions.values()) if (s.status !== 'disconnected') n++;
  return n;
}

function broadcastCount() { io.emit('onlineCount', activeCount()); }

function broadcastTopics() {
  const list = [];
  for (const [id, t] of topics.entries()) {
    const owner = sessions.get(t.ownerSid);
    if (owner && owner.status === 'waiting_topic') {
      const os = io.sockets.sockets.get(owner.socketId);
      if (os && os.connected) list.push({ id, text: t.text });
    }
  }
  io.emit('topicList', list);
}

// Called only from disconnect cleanup — fully tears down both sides.
function endChatForSession(sid) {
  const session = sessions.get(sid);
  if (!session) return;

  const { partnerId, roomId, topicId, isTopicOwner } = session;
  session.partnerId    = null;
  session.roomId       = null;
  session.topicId      = null;
  session.isTopicOwner = false;
  if (session.status !== 'disconnected') session.status = 'online';

  if (isTopicOwner && topicId) topics.delete(topicId);

  if (partnerId) {
    const partner = sessions.get(partnerId);
    if (partner) {
      const ps = io.sockets.sockets.get(partner.socketId);
      partner.partnerId    = null;
      partner.roomId       = null;
      partner.topicId      = null;
      partner.isTopicOwner = false;
      if (partner.status !== 'disconnected') partner.status = 'online';
      if (ps) { if (roomId) ps.leave(roomId); ps.emit('chatEnded'); }
    }
  }

  const mySocket = io.sockets.sockets.get(session.socketId);
  if (mySocket && roomId) mySocket.leave(roomId);
  if (roomId) roomHistory.delete(roomId);
  broadcastTopics();
}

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
        if (partner && partner.status !== 'disconnected') io.to(partner.socketId).emit('partnerReconnected');
        const history = (roomHistory.get(session.roomId) || []).map(m => ({
          text: m.text, fromSelf: m.senderSid === sid, ts: m.ts,
        }));
        const topicInfo = session.topicId
          ? { id: session.topicId, text: topics.get(session.topicId)?.text, isOwner: session.isTopicOwner }
          : null;
        socket.emit('reconnected', { status: 'in_chat', sessionId: sid, history, topic: topicInfo });

      } else if (session.status === 'waiting_topic' && session.topicId) {
        socket.emit('reconnected', {
          status: 'waiting_topic', sessionId: sid,
          topicId: session.topicId, topicText: topics.get(session.topicId)?.text || '',
        });
        broadcastTopics();

      } else {
        session.status = 'online'; session.partnerId = null; session.roomId = null;
        socket.emit('reconnected', { status: 'idle', sessionId: sid });
      }

    } else {
      sid = newId();
      sessions.set(sid, { socketId: socket.id, partnerId: null, roomId: null, status: 'online', topicId: null, isTopicOwner: false });
      socketToSid.set(socket.id, sid);
      socket.emit('registered', sid);
    }

    broadcastCount();
    // Send current topic list to this client
    const list = [];
    for (const [id, t] of topics.entries()) {
      const owner = sessions.get(t.ownerSid);
      if (owner && owner.status === 'waiting_topic') {
        const os = io.sockets.sockets.get(owner.socketId);
        if (os && os.connected) list.push({ id, text: t.text });
      }
    }
    socket.emit('topicList', list);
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
      const ps2 = sessions.get(partnerSid);
      const roomId = newId();
      session.partnerId = partnerSid; session.roomId = roomId; session.status = 'in_chat';
      ps2.partnerId     = sid;        ps2.roomId     = roomId; ps2.status     = 'in_chat';
      socket.join(roomId);
      const partnerSocket = io.sockets.sockets.get(ps2.socketId);
      if (partnerSocket) { partnerSocket.join(roomId); partnerSocket.emit('matched', { topic: null }); }
      socket.emit('matched', { topic: null });
    } else {
      session.status = 'waiting';
      waitingQueue.push(sid);
      socket.emit('waiting');
    }
  }));

  // ── createTopicAndWait ─────────────────────────────────────────────────────
  socket.on('createTopicAndWait', safe((payload) => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || session.partnerId) return;

    const raw = (payload && typeof payload === 'object') ? payload.text : payload;
    if (!raw) return;
    const topicText = String(raw).trim().slice(0, 32);
    if (!topicText) return;

    const qi = waitingQueue.indexOf(sid);
    if (qi !== -1) waitingQueue.splice(qi, 1);

    if (session.topicId && session.isTopicOwner) topics.delete(session.topicId);

    const topicId = newId();
    topics.set(topicId, { text: topicText, ownerSid: sid });
    session.topicId      = topicId;
    session.isTopicOwner = true;
    session.status       = 'waiting_topic';

    socket.emit('topicCreated', { topicId, topicText });
    broadcastTopics();
  }));

  // ── joinTopic ──────────────────────────────────────────────────────────────
  socket.on('joinTopic', safe((payload) => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || session.partnerId) return;

    const topicId = (payload && typeof payload === 'object') ? payload.topicId : payload;
    const topic   = topics.get(topicId);
    if (!topic) { socket.emit('topicNotFound'); broadcastTopics(); return; }

    const ownerSid     = topic.ownerSid;
    const ownerSession = sessions.get(ownerSid);
    if (!ownerSession || ownerSession.status !== 'waiting_topic' || ownerSid === sid) {
      socket.emit('topicNotFound'); broadcastTopics(); return;
    }

    const roomId = newId();
    session.partnerId = ownerSid; session.roomId = roomId; session.status = 'in_chat';
    session.topicId = topicId; session.isTopicOwner = false;
    ownerSession.partnerId = sid; ownerSession.roomId = roomId; ownerSession.status = 'in_chat';

    socket.join(roomId);
    const ownerSocket = io.sockets.sockets.get(ownerSession.socketId);
    if (ownerSocket) {
      ownerSocket.join(roomId);
      ownerSocket.emit('matched', { topic: { id: topicId, text: topic.text, isOwner: true } });
    }
    socket.emit('matched', { topic: { id: topicId, text: topic.text, isOwner: false } });
    broadcastTopics();
  }));

  // ── deleteTopic ────────────────────────────────────────────────────────────
  socket.on('deleteTopic', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session || !session.topicId || !session.isTopicOwner) return;

    const topicId = session.topicId;
    const roomId  = session.roomId;
    topics.delete(topicId);

    if (session.partnerId) {
      const partner = sessions.get(session.partnerId);
      if (partner) {
        const ps = io.sockets.sockets.get(partner.socketId);
        partner.partnerId = null; partner.roomId = null;
        partner.topicId = null; partner.isTopicOwner = false; partner.status = 'online';
        if (ps) { if (roomId) ps.leave(roomId); ps.emit('chatEnded'); }
      }
    }

    session.partnerId = null; session.roomId = null;
    session.topicId = null; session.isTopicOwner = false; session.status = 'online';
    if (roomId) { socket.leave(roomId); roomHistory.delete(roomId); }
    broadcastTopics();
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
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session) return;

    const partnerSid = session.partnerId;
    const roomId     = session.roomId;

    if (partnerSid) {
      const partner = sessions.get(partnerSid);
      if (partner) {
        const ps = io.sockets.sockets.get(partner.socketId);
        partner.partnerId = null; partner.roomId = null;

        if (partner.isTopicOwner && partner.topicId) {
          partner.status = 'waiting_topic';
          if (ps) {
            if (roomId) ps.leave(roomId);
            ps.emit('backToTopicWait', { topicId: partner.topicId, topicText: topics.get(partner.topicId)?.text || '' });
          }
        } else {
          partner.status = 'online'; partner.topicId = null; partner.isTopicOwner = false;
          if (ps) { if (roomId) ps.leave(roomId); ps.emit('chatEnded'); }
        }
      }
    }

    if (session.isTopicOwner && session.topicId) {
      session.partnerId = null; session.roomId = null; session.status = 'waiting_topic';
      if (roomId) socket.leave(roomId);
      socket.emit('backToTopicWait', { topicId: session.topicId, topicText: topics.get(session.topicId)?.text || '' });
    } else {
      session.partnerId = null; session.roomId = null; session.status = 'online';
      session.topicId = null; session.isTopicOwner = false;
      if (roomId) socket.leave(roomId);
    }

    if (roomId) roomHistory.delete(roomId);
    broadcastTopics();
  }));

  // ── cancelWaiting ──────────────────────────────────────────────────────────
  socket.on('cancelWaiting', safe(() => {
    const sid = socketToSid.get(socket.id);
    if (!sid) return;
    const session = sessions.get(sid);
    if (!session) return;

    const qi = waitingQueue.indexOf(sid);
    if (qi !== -1) waitingQueue.splice(qi, 1);

    if (session.isTopicOwner && session.topicId) {
      topics.delete(session.topicId);
      session.topicId = null; session.isTopicOwner = false;
      broadcastTopics();
    }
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

    broadcastTopics(); // topic owner disconnected → hide their chip

    const timer = setTimeout(() => {
      const s = sessions.get(sid);
      if (s && s.status === 'disconnected') {
        endChatForSession(sid);
        sessions.delete(sid);
        cleanupTimers.delete(sid);
        broadcastCount();
        broadcastTopics();
      }
    }, 60_000);
    cleanupTimers.set(sid, timer);

    broadcastCount();
  }));

});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`Anonim chat → http://localhost:${PORT}`));

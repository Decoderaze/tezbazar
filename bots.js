/**
 * Test bots — each connects as a regular anonymous user,
 * waits in the queue, and replies to every incoming message
 * with its own fixed phrase.
 *
 * Usage:  node bots.js
 *         node bots.js --url http://localhost:4000   (custom server)
 */

const { io } = require('socket.io-client');

const SERVER = process.argv.find(a => a.startsWith('--url='))?.split('=')[1]
            ?? 'http://localhost:4000';

const BOT_DEFS = [
  { name: 'Leyla',   phrase: '😊 Mən Leyla botuyam. Nə kömək edə bilərəm?' },
  { name: 'Rauf',    phrase: '👋 Rauf burada. Hər şey yaxşıdır?' },
  { name: 'Nigar',   phrase: '🌸 Nigar danışır. Söhbətə hazıram!' },
  { name: 'Tural',   phrase: '🤙 Tural hazır. Nə xəbər var?' },
  { name: 'Sevinc',  phrase: '🦋 Sevinc burada. Gülümsə, hər şey yaxşı olacaq!' },
  { name: 'Orxan',   phrase: '🔥 Orxan yazır. Maraqlı söhbət olacaq!' },
];

const REJOIN_DELAY = 2_000;                            // ms before re-queuing after chat ends
const REPLY_DELAY  = () => 800 + Math.random() * 1400; // simulate human typing delay
// Stagger bot starts so they don't all pair with each other at once
const START_STAGGER = 4_000;                            // ms between each bot connecting
// If a bot detects it's chatting with another bot, end the chat and re-queue
const BOT_PHRASES = new Set(BOT_DEFS.map(b => b.phrase));

function startBot(def) {
  let chatActive    = false;
  let replyTimer    = null;
  let botBotTimer   = null;  // timer to break bot-bot chats

  const socket = io(SERVER, {
    reconnection: true,
    reconnectionDelay: 1500,
  });

  function queue() {
    chatActive = false;
    socket.emit('findPartner');
    console.log(`[${def.name}] In queue, waiting for a real user…`);
  }

  function endAndRequeue(reason) {
    if (!chatActive) return;
    chatActive = false;
    clearTimeout(replyTimer);
    clearTimeout(botBotTimer);
    socket.emit('endChat');
    console.log(`[${def.name}] ${reason} — re-queuing.`);
    setTimeout(queue, REJOIN_DELAY);
  }

  function reply() {
    if (!chatActive) return;
    clearTimeout(replyTimer);
    replyTimer = setTimeout(() => {
      if (!chatActive) return;
      socket.emit('sendMessage', { text: def.phrase });
      console.log(`[${def.name}] ↑ sent phrase`);
    }, REPLY_DELAY());
  }

  /* ── socket events ── */

  socket.on('connect', () => {
    console.log(`[${def.name}] Connected.`);
    socket.emit('register', null); // fresh session each time
  });

  socket.on('registered', () => queue());

  socket.on('matched', () => {
    chatActive = true;
    console.log(`[${def.name}] Matched!`);

    // Send greeting after a natural pause
    replyTimer = setTimeout(() => {
      if (chatActive) {
        socket.emit('sendMessage', { text: def.phrase });
        console.log(`[${def.name}] ↑ sent greeting`);
      }
    }, REPLY_DELAY());

    // Safety: if no human message arrives in 15 s, assume bot-bot → break
    botBotTimer = setTimeout(() => {
      endAndRequeue('No human message in 15 s (bot-bot pair suspected)');
    }, 15_000);
  });

  socket.on('message', ({ text }) => {
    console.log(`[${def.name}] ↓ received: "${text.slice(0, 60)}"`);
    clearTimeout(botBotTimer); // real-ish message arrived

    if (BOT_PHRASES.has(text)) {
      // Talking to another bot — end immediately
      endAndRequeue('Detected bot-bot chat');
      return;
    }

    reply();
  });

  socket.on('chatEnded', () => {
    console.log(`[${def.name}] User ended chat. Re-queuing…`);
    chatActive = false;
    clearTimeout(replyTimer);
    clearTimeout(botBotTimer);
    setTimeout(queue, REJOIN_DELAY);
  });

  socket.on('partnerDisconnected', () => {
    console.log(`[${def.name}] Partner temporarily disconnected.`);
  });

  socket.on('partnerReconnected', () => {
    console.log(`[${def.name}] Partner reconnected.`);
    clearTimeout(botBotTimer);
  });

  socket.on('disconnect', () => {
    chatActive = false;
    clearTimeout(replyTimer);
    clearTimeout(botBotTimer);
    console.log(`[${def.name}] Socket lost, reconnecting…`);
  });

  socket.on('connect_error', (err) => {
    console.error(`[${def.name}] Error: ${err.message}`);
  });
}

console.log(`Starting ${BOT_DEFS.length} bots → ${SERVER}`);
console.log(`Staggered start: one bot every ${START_STAGGER / 1000}s\n`);
BOT_DEFS.forEach((def, i) => setTimeout(() => startBot(def), i * START_STAGGER));

// Keep process alive
process.on('SIGINT', () => {
  console.log('\nShutting down bots.');
  process.exit(0);
});

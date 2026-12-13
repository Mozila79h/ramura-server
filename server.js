'use strict';

/**
 * RAMURA TCG Multiplayer Server
 * Node.js + Express + Socket.IO
 *
 * Install: npm install express socket.io
 * Start:   node server.js
 *
 * Existing HTML events supported:
 *   client -> create-room { name, cards, playerName }
 *   client -> join-room   { code, name, cards, playerName }
 *   server -> room-created / room-joined / room-update / room-error
 *
 * Multiplayer events available for the HTML integration:
 *   client -> start-game
 *   server -> game-started (private deck sent to each player)
 *   client -> game-action { actionId, type, payload }
 *   server -> game-action (relayed to the other player)
 *   client -> game-state  { revision, state }
 *   server -> game-state  (relayed to the other player)
 *   client -> leave-room
 *
 * Important: this server manages rooms and relays gameplay messages. The HTML
 * game engine must emit/listen to game-action (or game-state) for actual play
 * synchronization. It does not independently validate RAMURA card rules.
 */

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 5000;
const MAX_PAYLOAD_BYTES = Number(process.env.MAX_PAYLOAD_BYTES) || 256 * 1024;
const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const io = new Server(server, {
  cors: {
    origin: ALLOWED_ORIGIN === '*' ? '*' : ALLOWED_ORIGIN.split(',').map(v => v.trim()),
    methods: ['GET', 'POST'],
  },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: MAX_PAYLOAD_BYTES,
  pingInterval: 25000,
  pingTimeout: 20000,
});

// code -> { code, players: Map(socketId -> player), status, createdAt, startedAt, revision }
const rooms = new Map();

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
// Keep the existing image/static hosting behavior: files in ./public remain
// available at the server root, e.g. /cartas/cailan.webp.
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (_req, res) => {
  res.json({ service: 'RAMURA TCG Multiplayer', status: 'online', version: 2 });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'RAMURA TCG Multiplayer', rooms: rooms.size, players: countPlayers() });
});

function countPlayers() {
  let total = 0;
  for (const room of rooms.values()) total += room.players.size;
  return total;
}

function makeCode() {
  let code;
  do {
    const bytes = crypto.randomBytes(ROOM_CODE_LENGTH);
    code = Array.from(bytes, b => ROOM_CODE_CHARS[b % ROOM_CODE_CHARS.length]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanText(value, fallback, maxLength = 24) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[<>\u0000-\u001F\u007F]/g, '').trim();
  return (cleaned || fallback).slice(0, maxLength);
}

function cleanDeck(payload) {
  if (!payload || !Array.isArray(payload.cards) || payload.cards.length !== 12) return null;
  const cards = payload.cards;
  if (cards.some(id => typeof id !== 'string' || id.length < 1 || id.length > 80)) return null;
  return {
    name: cleanText(payload.name, 'Baralho Multiplayer', 32),
    cards: cards.slice(),
    playerName: cleanText(payload.playerName, 'Duelista', 24),
  };
}

function getRoomForSocket(socket) {
  const code = socket.data.roomCode;
  if (!code) return null;
  const room = rooms.get(code);
  if (!room || !room.players.has(socket.id)) return null;
  return room;
}

function getOpponent(room, socketId) {
  for (const [id, player] of room.players) {
    if (id !== socketId) return { id, player };
  }
  return null;
}

function getSeat(room, socketId) {
  let index = 0;
  for (const id of room.players.keys()) {
    if (id === socketId) return index;
    index += 1;
  }
  return -1;
}

function roomSummary(room, message = '') {
  return {
    code: room.code,
    players: room.players.size,
    maxPlayers: 2,
    status: room.status,
    message,
    playerNames: Array.from(room.players.values(), p => p.playerName),
  };
}

function emitRoomUpdate(room, message = '') {
  io.to(room.code).emit('room-update', roomSummary(room, message));
}

function sendRoomError(socket, message) {
  socket.emit('room-error', { message });
}

function removePlayer(socket, reason = 'Um duelista saiu da sala.') {
  const room = getRoomForSocket(socket);
  if (!room) {
    socket.data.roomCode = null;
    return;
  }

  room.players.delete(socket.id);
  socket.leave(room.code);
  socket.data.roomCode = null;

  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }

  // If a player leaves during a match, the remaining player returns to the room
  // waiting state. The HTML can show a reconnect/return-to-menu message.
  if (room.status === 'playing') room.status = 'waiting';
  room.revision += 1;
  emitRoomUpdate(room, reason);
  io.to(room.code).emit('opponent-left', { message: reason });
}

function validRoomCode(value) {
  return typeof value === 'string' && /^[A-HJ-NP-Z2-9]{6}$/i.test(value.trim());
}

io.on('connection', socket => {
  socket.emit('server-ready', { service: 'RAMURA TCG Multiplayer', version: 2 });

  socket.on('create-room', payload => {
    // A socket may belong to only one room at a time.
    if (getRoomForSocket(socket)) removePlayer(socket, 'O duelista saiu para criar outra sala.');

    const deck = cleanDeck(payload);
    if (!deck) {
      sendRoomError(socket, 'O baralho deve conter exatamente 12 cartas válidas.');
      return;
    }
    if (rooms.size >= MAX_ROOMS) {
      sendRoomError(socket, 'O servidor atingiu o limite de salas. Tente novamente em alguns instantes.');
      return;
    }

    const code = makeCode();
    const room = {
      code,
      players: new Map(),
      status: 'waiting',
      createdAt: Date.now(),
      startedAt: null,
      revision: 0,
      lastActionAt: null,
    };
    room.players.set(socket.id, deck);
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    socket.emit('room-created', roomSummary(room, 'Sala criada! Compartilhe o código com seu amigo.'));
    emitRoomUpdate(room);
  });

  socket.on('join-room', payload => {
    const deck = cleanDeck(payload);
    const code = typeof payload?.code === 'string' ? payload.code.trim().toUpperCase() : '';

    if (!deck) {
      sendRoomError(socket, 'O baralho deve conter exatamente 12 cartas válidas.');
      return;
    }
    if (!validRoomCode(code)) {
      sendRoomError(socket, 'Código de sala inválido.');
      return;
    }

    const room = rooms.get(code);
    if (!room) {
      sendRoomError(socket, 'Sala não encontrada. Confira o código.');
      return;
    }
    if (room.status === 'playing') {
      sendRoomError(socket, 'Essa partida já começou.');
      return;
    }
    if (room.players.size >= 2) {
      sendRoomError(socket, 'Essa sala já está cheia.');
      return;
    }

    if (getRoomForSocket(socket)) removePlayer(socket, 'O duelista saiu para entrar em outra sala.');

    room.players.set(socket.id, deck);
    socket.join(code);
    socket.data.roomCode = code;

    socket.emit('room-joined', roomSummary(room, 'Você entrou na sala! Os dois duelistas estão conectados.'));
    emitRoomUpdate(room);
  });

  // Host starts the match. Each player receives their own selected deck only.
  socket.on('start-game', () => {
    const room = getRoomForSocket(socket);
    if (!room) return sendRoomError(socket, 'Você não está em uma sala.');
    if (getSeat(room, socket.id) !== 0) return sendRoomError(socket, 'Somente quem criou a sala pode iniciar a partida.');
    if (room.players.size !== 2) return sendRoomError(socket, 'Aguardando o segundo duelista entrar na sala.');
    if (room.status === 'playing') return sendRoomError(socket, 'A partida já foi iniciada.');

    room.status = 'playing';
    room.startedAt = Date.now();
    room.revision += 1;

    for (const [id, player] of room.players) {
      io.to(id).emit('game-started', {
        code: room.code,
        seat: getSeat(room, id),
        opponentName: getOpponent(room, id)?.player.playerName || 'Duelista',
        playerName: player.playerName,
        deck: player.cards.slice(),
        opponentDeck: getOpponent(room, id)?.player.cards.slice() || [],
        revision: room.revision,
      });
    }
    emitRoomUpdate(room, 'A partida começou!');
  });

  // Relay one gameplay action to the opponent. The sender is not echoed back.
  // The HTML should include an actionId to help ignore accidental duplicates.
  socket.on('game-action', message => {
    const room = getRoomForSocket(socket);
    if (!room || room.status !== 'playing') return sendRoomError(socket, 'Não existe uma partida ativa nesta sala.');
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;

    const serialized = JSON.stringify(message);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES / 2) {
      return sendRoomError(socket, 'A ação enviada é grande demais.');
    }
    const type = cleanText(message.type, '', 48);
    if (!type) return sendRoomError(socket, 'Ação multiplayer inválida.');

    const opponent = getOpponent(room, socket.id);
    if (!opponent) return sendRoomError(socket, 'O adversário não está conectado.');

    room.revision += 1;
    room.lastActionAt = Date.now();
    io.to(opponent.id).emit('game-action', {
      actionId: cleanText(message.actionId, crypto.randomUUID(), 80),
      type,
      payload: message.payload ?? null,
      fromSeat: getSeat(room, socket.id),
      revision: room.revision,
    });
    socket.emit('game-action-accepted', {
      actionId: cleanText(message.actionId, '', 80),
      revision: room.revision,
    });
  });

  // Optional snapshot relay for recovery/reconnection. This is a relay, not a
  // trusted authoritative game state; the HTML must decide what may be shared.
  socket.on('game-state', message => {
    const room = getRoomForSocket(socket);
    if (!room || room.status !== 'playing') return;
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;

    const serialized = JSON.stringify(message);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES / 2) {
      return sendRoomError(socket, 'O estado enviado é grande demais.');
    }
    const opponent = getOpponent(room, socket.id);
    if (!opponent) return;

    room.revision += 1;
    io.to(opponent.id).emit('game-state', {
      state: message.state ?? null,
      revision: room.revision,
      fromSeat: getSeat(room, socket.id),
    });
  });

  socket.on('leave-room', () => removePlayer(socket, 'O outro duelista saiu da sala.'));

  socket.on('disconnect', () => {
    removePlayer(socket, 'O outro duelista se desconectou.');
  });
});

// Remove abandoned empty rooms defensively. Normally empty rooms are deleted
// immediately when their final player leaves.
const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.players.size === 0 || now - room.createdAt > 6 * 60 * 60 * 1000) {
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);
cleanup.unref?.();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RAMURA TCG Multiplayer server listening on port ${PORT}`);
});

function shutdown(signal) {
  console.log(`${signal} received. Closing RAMURA TCG server...`);
  io.close(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

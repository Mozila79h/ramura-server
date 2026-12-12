const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.ALLOWED_ORIGIN || '*', methods: ['GET', 'POST'] }
});

const rooms = new Map();
const PORT = process.env.PORT || 3000;
// Hospedagem das artes das cartas
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (_req, res) => res.json({ service: 'RAMURA TCG Multiplayer', status: 'online' }));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from(crypto.randomBytes(6), b => chars[b % chars.length]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanDeck(payload) {
  if (!payload || !Array.isArray(payload.cards) || payload.cards.length !== 12) return null;
  if (payload.cards.some(id => typeof id !== 'string' || id.length > 80)) return null;
  return {
    name: String(payload.name || 'Baralho Multiplayer').slice(0, 24),
    cards: payload.cards.slice(),
    playerName: String(payload.playerName || 'Duelista').slice(0, 24)
  };
}

function roomSummary(room, message) {
  return { code: room.code, players: room.players.size, message };
}

io.on('connection', socket => {
  socket.on('create-room', payload => {
    const deck = cleanDeck(payload);
    if (!deck) return socket.emit('room-error', { message: 'O baralho deve conter exatamente 12 cartas válidas.' });
    const code = makeCode();
    const room = { code, players: new Map(), createdAt: Date.now() };
    room.players.set(socket.id, deck);
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit('room-created', roomSummary(room, 'Sala criada! Compartilhe o código com seu amigo.'));
    socket.emit('room-update', roomSummary(room));
  });

  socket.on('join-room', payload => {
    const deck = cleanDeck(payload);
    const code = String(payload?.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!deck) return socket.emit('room-error', { message: 'O baralho deve conter exatamente 12 cartas válidas.' });
    if (!room) return socket.emit('room-error', { message: 'Sala não encontrada. Confira o código.' });
    if (room.players.size >= 2) return socket.emit('room-error', { message: 'Essa sala já está cheia.' });
    room.players.set(socket.id, deck);
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit('room-joined', roomSummary(room, 'Você entrou na sala! A conexão entre os dois duelistas está pronta.'));
    io.to(code).emit('room-update', roomSummary(room));
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    room.players.delete(socket.id);
    if (room.players.size === 0) rooms.delete(code);
    else io.to(code).emit('room-update', roomSummary(room, 'O outro duelista se desconectou.'));
  });
});

server.listen(PORT, () => console.log(`RAMURA TCG server listening on ${PORT}`));

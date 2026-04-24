const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { nanoid } = require('nanoid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// --- Color Palette (12 distinct colors for dark background) ---
const COLORS = [
  [79, 195, 247],   // light blue
  [255, 138, 101],  // coral
  [129, 199, 132],  // green
  [255, 213, 79],   // amber
  [206, 147, 216],  // purple
  [77, 208, 225],   // cyan
  [255, 171, 145],  // peach
  [174, 213, 129],  // lime
  [149, 117, 205],  // deep purple
  [255, 183, 77],   // orange
  [240, 98, 146],   // pink
  [128, 203, 196],  // teal
];

// --- Room State ---
// rooms: Map<roomId, { colorIndex, users: Map<socketId, { nickname, color, userId }> }>
const rooms = new Map();

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('join-room', ({ roomId, nickname }) => {
    // Create or get room
    if (!roomId || !rooms.has(roomId)) {
      roomId = roomId || nanoid(6);
      rooms.set(roomId, { colorIndex: 0, users: new Map() });
    }

    const room = rooms.get(roomId);
    const color = COLORS[room.colorIndex % COLORS.length];
    room.colorIndex++;

    const userId = socket.id;
    const userInfo = { nickname, color, userId };
    room.users.set(socket.id, userInfo);

    socket.join(roomId);
    currentRoom = roomId;

    // Send room info to the joining user
    const users = [];
    for (const [, u] of room.users) {
      users.push({ userId: u.userId, nickname: u.nickname, color: u.color });
    }

    socket.emit('room-joined', { roomId, userId, color, users });

    // Broadcast to others
    socket.to(roomId).emit('user-joined', { userId, nickname, color });
  });

  socket.on('note-on', ({ note, velocity }) => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;
    const user = room.users.get(socket.id);
    if (!user) return;

    socket.to(currentRoom).emit('note-on', {
      userId: user.userId,
      note,
      velocity,
      color: user.color,
    });
  });

  socket.on('note-off', ({ note }) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('note-off', {
      userId: socket.id,
      note,
    });
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;

    room.users.delete(socket.id);
    socket.to(currentRoom).emit('user-left', { userId: socket.id });

    // Clean up empty rooms
    if (room.users.size === 0) {
      rooms.delete(currentRoom);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`midi-multi server running on port ${PORT}`);
});

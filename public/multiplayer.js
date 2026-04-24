(() => {
  'use strict';

  const piano = window.MidiPiano;
  const socket = io();

  let myUserId = null;
  let myRoomId = null;
  let myNickname = null;

  // Track remote users' held notes for disconnect cleanup
  const remoteNotes = new Map(); // userId -> Set<noteNumber>

  // --- DOM refs ---
  const joinOverlay = document.getElementById('join-overlay');
  const nicknameInput = document.getElementById('nickname-input');
  const joinBtn = document.getElementById('join-btn');
  const shareBar = document.getElementById('share-bar');
  const roomIdSpan = document.getElementById('room-id-display');
  const copyLinkBtn = document.getElementById('copy-link-btn');
  const userListEl = document.getElementById('user-list');
  const connectionStatus = document.getElementById('connection-status');

  // --- Room ID from URL ---
  function getRoomFromURL() {
    const params = new URLSearchParams(window.location.search);
    return params.get('room');
  }

  function updateURL(roomId) {
    const url = new URL(window.location);
    url.searchParams.set('room', roomId);
    history.replaceState(null, '', url);
  }

  // --- Join Flow ---
  joinBtn.addEventListener('click', doJoin);
  nicknameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doJoin();
  });

  function doJoin() {
    const nickname = nicknameInput.value.trim();
    if (!nickname) {
      nicknameInput.focus();
      return;
    }
    myNickname = nickname;
    const roomId = getRoomFromURL() || null;
    socket.emit('join-room', { roomId, nickname });
  }

  // --- Socket Events ---
  socket.on('room-joined', ({ roomId, userId, color, users }) => {
    myUserId = userId;
    myRoomId = roomId;

    piano.setLocalColor(color);
    updateURL(roomId);

    // Hide join overlay, show share bar
    joinOverlay.style.display = 'none';
    shareBar.style.display = 'flex';
    roomIdSpan.textContent = roomId;

    // Render user list
    renderUserList(users);
  });

  socket.on('user-joined', ({ userId, nickname, color }) => {
    addUserToList(userId, nickname, color);
  });

  socket.on('user-left', ({ userId }) => {
    removeUserFromList(userId);

    // Release all notes held by this user
    const notes = remoteNotes.get(userId);
    if (notes) {
      for (const noteNumber of notes) {
        piano.removeActiveNote(userId, noteNumber);
      }
      remoteNotes.delete(userId);
    }
  });

  socket.on('note-on', ({ userId, note, velocity, color }) => {
    if (!remoteNotes.has(userId)) remoteNotes.set(userId, new Set());
    remoteNotes.get(userId).add(note);
    piano.addActiveNote(userId, note, velocity, color);
  });

  socket.on('note-off', ({ userId, note }) => {
    const notes = remoteNotes.get(userId);
    if (notes) notes.delete(note);
    piano.removeActiveNote(userId, note);
  });

  // --- Connection status ---
  socket.on('connect', () => {
    if (connectionStatus) connectionStatus.textContent = '';
    // Re-join on reconnect
    if (myRoomId && myNickname) {
      socket.emit('join-room', { roomId: myRoomId, nickname: myNickname });
    }
  });

  socket.on('disconnect', () => {
    if (connectionStatus) connectionStatus.textContent = '재연결 중...';
  });

  // --- Hook local notes to emit ---
  piano.onLocalNoteOn = (noteNumber, velocity) => {
    socket.emit('note-on', { note: noteNumber, velocity });
  };

  piano.onLocalNoteOff = (noteNumber) => {
    socket.emit('note-off', { note: noteNumber });
  };

  // --- Share link ---
  copyLinkBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(window.location.href).then(() => {
      copyLinkBtn.textContent = 'Copied!';
      setTimeout(() => { copyLinkBtn.textContent = 'Copy Link'; }, 1500);
    });
  });

  // --- User List UI ---
  function renderUserList(users) {
    userListEl.innerHTML = '';
    for (const u of users) {
      addUserToList(u.userId, u.nickname, u.color);
    }
  }

  function addUserToList(userId, nickname, color) {
    const el = document.createElement('span');
    el.className = 'user-tag';
    el.dataset.userId = userId;
    const [r, g, b] = color;
    el.innerHTML = `<span class="user-dot" style="background:rgb(${r},${g},${b})"></span>${escapeHtml(nickname)}`;
    if (userId === myUserId) el.classList.add('me');
    userListEl.appendChild(el);
  }

  function removeUserFromList(userId) {
    const el = userListEl.querySelector(`[data-user-id="${userId}"]`);
    if (el) el.remove();
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
})();

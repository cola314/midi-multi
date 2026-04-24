window.MidiPiano = (() => {
  'use strict';

  // --- Constants ---
  const FIRST_MIDI_NOTE = 21; // A0
  const LAST_MIDI_NOTE = 108; // C8
  const SCROLL_SPEED = 200; // pixels per second
  let localColor = [79, 195, 247]; // default light blue, updated on join
  const LOCAL_USER_ID = '__local__';

  // --- Callbacks (set by multiplayer.js) ---
  let onLocalNoteOn = null;
  let onLocalNoteOff = null;

  // --- Audio: Tone.js Piano Sampler ---
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function midiNoteToName(noteNumber) {
    const octave = Math.floor(noteNumber / 12) - 1;
    const name = NOTE_NAMES[noteNumber % 12];
    return name + octave;
  }

  Tone.context.lookAhead = 0;

  const pianoGain = new Tone.Gain(0.8).toDestination();
  const metronomeGain = new Tone.Gain(0.3).toDestination();

  let samplerReady = false;
  const sampler = new Tone.Sampler({
    urls: {
      A0: 'A0.mp3', C1: 'C1.mp3', 'D#1': 'Ds1.mp3', 'F#1': 'Fs1.mp3',
      A1: 'A1.mp3', C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3',
      A2: 'A2.mp3', C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3',
      A3: 'A3.mp3', C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3',
      A4: 'A4.mp3', C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3',
      A5: 'A5.mp3', C6: 'C6.mp3', 'D#6': 'Ds6.mp3', 'F#6': 'Fs6.mp3',
      A6: 'A6.mp3', C7: 'C7.mp3', 'D#7': 'Ds7.mp3', 'F#7': 'Fs7.mp3',
      A7: 'A7.mp3', C8: 'C8.mp3',
    },
    release: 1,
    baseUrl: 'https://tonejs.github.io/audio/salamander/',
    onload: () => {
      samplerReady = true;
      console.log('Piano samples loaded');
      const loadingEl = document.getElementById('sample-loading');
      if (loadingEl) loadingEl.remove();
    },
  }).connect(pianoGain);

  function playNoteOn(noteNumber, velocity) {
    if (!samplerReady) return;
    if (Tone.context.state !== 'running') Tone.context.resume();
    sampler.triggerAttack(midiNoteToName(noteNumber), Tone.now(), velocity / 127);
  }

  function playNoteOff(noteNumber) {
    if (!samplerReady) return;
    sampler.triggerRelease(midiNoteToName(noteNumber), Tone.now());
  }

  // --- State ---
  // Composite key: "userId-noteNumber" -> { noteNumber, velocity, startTime, color }
  let activeNotes = {};
  let fallingNotes = []; // { noteNumber, velocity, startTime, endTime, color }
  let midiAccess = null;
  let currentInput = null;

  // Track how many users hold each key (for highlight ref counting)
  const keyHoldCount = {}; // noteNumber -> count

  // --- Recording & Replay State ---
  let isRecording = false;
  let recordStartTime = 0;
  let recordedEvents = [];
  let isPlaying = false;
  let replayTimeouts = [];

  // --- DOM refs ---
  const statusEl = document.getElementById('midi-status');
  const deviceSelect = document.getElementById('device-select');
  const pianoEl = document.getElementById('piano');
  const canvas = document.getElementById('waterfall');
  const ctx = canvas.getContext('2d');

  // --- Piano keyboard build ---
  const BLACK_IN_OCTAVE = new Set([1, 3, 6, 8, 10]);

  function isBlackKey(midiNote) {
    return BLACK_IN_OCTAVE.has(midiNote % 12);
  }

  function buildPiano() {
    const whiteKeys = [];
    const blackKeys = [];

    for (let note = FIRST_MIDI_NOTE; note <= LAST_MIDI_NOTE; note++) {
      const el = document.createElement('div');
      el.dataset.note = note;
      if (isBlackKey(note)) {
        el.className = 'key black';
        blackKeys.push({ note, el });
      } else {
        el.className = 'key white';
        whiteKeys.push({ note, el });
        pianoEl.appendChild(el);
      }
    }

    const totalWhite = whiteKeys.length;
    const whiteWidth = 100 / totalWhite;
    const whiteIndexMap = {};
    whiteKeys.forEach((wk, i) => { whiteIndexMap[wk.note] = i; });

    blackKeys.forEach(({ note, el }) => {
      let prevWhite = note - 1;
      while (prevWhite >= FIRST_MIDI_NOTE && isBlackKey(prevWhite)) prevWhite--;
      const wIndex = whiteIndexMap[prevWhite];
      if (wIndex === undefined) return;
      const leftPercent = (wIndex + 1) * whiteWidth - whiteWidth * 0.3;
      el.style.left = leftPercent + '%';
      el.style.width = whiteWidth * 0.6 + '%';
      pianoEl.appendChild(el);
    });
  }

  function highlightKey(noteNumber, velocity, color) {
    const el = pianoEl.querySelector(`[data-note="${noteNumber}"]`);
    if (!el) return;
    keyHoldCount[noteNumber] = (keyHoldCount[noteNumber] || 0) + 1;
    const c = color || localColor;
    const alpha = 0.4 + 0.6 * (velocity / 127);
    el.style.setProperty('--highlight', `rgba(${c[0]},${c[1]},${c[2]},${alpha})`);
    el.classList.add('active');
  }

  function unhighlightKey(noteNumber) {
    const count = (keyHoldCount[noteNumber] || 1) - 1;
    keyHoldCount[noteNumber] = count;
    if (count <= 0) {
      delete keyHoldCount[noteNumber];
      const el = pianoEl.querySelector(`[data-note="${noteNumber}"]`);
      if (el) el.classList.remove('active');
    }
  }

  // --- Note geometry helpers ---
  let keyRectCache = {};

  function getKeyRect(noteNumber) {
    if (keyRectCache[noteNumber]) return keyRectCache[noteNumber];
    const el = pianoEl.querySelector(`[data-note="${noteNumber}"]`);
    if (!el) return null;
    const canvasRect = canvas.getBoundingClientRect();
    const keyRect = el.getBoundingClientRect();
    const result = { x: keyRect.left - canvasRect.left, width: keyRect.width };
    keyRectCache[noteNumber] = result;
    return result;
  }

  function invalidateKeyRectCache() { keyRectCache = {}; }
  function getNoteX(noteNumber) { const r = getKeyRect(noteNumber); return r ? r.x : 0; }
  function getNoteWidth(noteNumber) { const r = getKeyRect(noteNumber); return r ? r.width : 10; }

  // --- Waterfall rendering ---
  function resizeCanvas() {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
    ctx.scale(devicePixelRatio, devicePixelRatio);
    invalidateKeyRectCache();
  }

  function render(now) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.04)';
    ctx.lineWidth = 1;
    for (let n = FIRST_MIDI_NOTE; n <= LAST_MIDI_NOTE; n++) {
      if (isBlackKey(n)) continue;
      const rect = getKeyRect(n);
      if (!rect) continue;
      ctx.beginPath();
      ctx.moveTo(rect.x, 0);
      ctx.lineTo(rect.x, h);
      ctx.stroke();
    }

    const allNotes = [
      ...fallingNotes.map(n => ({ ...n, active: false })),
      ...Object.values(activeNotes).map(info => ({
        noteNumber: info.noteNumber,
        velocity: info.velocity,
        startTime: info.startTime,
        endTime: now,
        color: info.color,
        active: true,
      })),
    ];

    for (const note of allNotes) {
      const duration = (note.endTime - note.startTime) / 1000;
      const noteHeight = duration * SCROLL_SPEED;
      const timeSinceEnd = (now - note.endTime) / 1000;
      const bottom = h - timeSinceEnd * SCROLL_SPEED;
      const top = bottom - noteHeight;

      if (bottom < 0 || top > h) continue;

      const x = getNoteX(note.noteNumber);
      const nw = getNoteWidth(note.noteNumber);
      const alpha = 0.5 + 0.5 * (note.velocity / 127);
      const [r, g, b] = note.color || localColor;

      ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
      const radius = 3;
      const drawTop = Math.max(top, 0);
      const drawBottom = Math.min(bottom, h);
      const drawHeight = drawBottom - drawTop;
      if (drawHeight <= 0) continue;

      ctx.beginPath();
      ctx.moveTo(x + radius, drawTop);
      ctx.lineTo(x + nw - radius, drawTop);
      ctx.quadraticCurveTo(x + nw, drawTop, x + nw, drawTop + radius);
      ctx.lineTo(x + nw, drawBottom - radius);
      ctx.quadraticCurveTo(x + nw, drawBottom, x + nw - radius, drawBottom);
      ctx.lineTo(x + radius, drawBottom);
      ctx.quadraticCurveTo(x, drawBottom, x, drawBottom - radius);
      ctx.lineTo(x, drawTop + radius);
      ctx.quadraticCurveTo(x, drawTop, x + radius, drawTop);
      ctx.fill();
    }

    fallingNotes = fallingNotes.filter(n => {
      const timeSinceEnd = (now - n.endTime) / 1000;
      return (h - timeSinceEnd * SCROLL_SPEED) > 0;
    });

    requestAnimationFrame(render);
  }

  // --- Public API for multiplayer ---
  function addActiveNote(userId, noteNumber, velocity, color) {
    const key = `${userId}-${noteNumber}`;
    activeNotes[key] = { noteNumber, velocity, startTime: performance.now(), color };
    highlightKey(noteNumber, velocity, color);
    playNoteOn(noteNumber, velocity);
  }

  function removeActiveNote(userId, noteNumber) {
    const key = `${userId}-${noteNumber}`;
    const info = activeNotes[key];
    if (info) {
      fallingNotes.push({
        noteNumber, velocity: info.velocity,
        startTime: info.startTime, endTime: performance.now(),
        color: info.color,
      });
      delete activeNotes[key];
    }
    unhighlightKey(noteNumber);
    playNoteOff(noteNumber);
  }

  // --- Local note helpers (used by MIDI, pointer, replay) ---
  function localNoteOn(noteNumber, velocity) {
    const key = `${LOCAL_USER_ID}-${noteNumber}`;
    activeNotes[key] = { noteNumber, velocity, startTime: performance.now(), color: localColor };
    highlightKey(noteNumber, velocity, localColor);
    playNoteOn(noteNumber, velocity);
    if (onLocalNoteOn) onLocalNoteOn(noteNumber, velocity);
  }

  function localNoteOff(noteNumber) {
    const key = `${LOCAL_USER_ID}-${noteNumber}`;
    const info = activeNotes[key];
    if (info) {
      fallingNotes.push({
        noteNumber, velocity: info.velocity,
        startTime: info.startTime, endTime: performance.now(),
        color: info.color,
      });
      delete activeNotes[key];
    }
    unhighlightKey(noteNumber);
    playNoteOff(noteNumber);
    if (onLocalNoteOff) onLocalNoteOff(noteNumber);
  }

  // --- MIDI handling ---
  function onMIDIMessage(e) {
    const [status, noteNumber, velocity] = e.data;
    const command = status & 0xf0;

    if (command === 0x90 && velocity > 0) {
      if (isRecording) {
        if (recordedEvents.length === 0) recordStartTime = performance.now();
        recordedEvents.push({ type: 'on', note: noteNumber, velocity, time: performance.now() - recordStartTime });
      }
      localNoteOn(noteNumber, velocity);
    } else if (command === 0x80 || (command === 0x90 && velocity === 0)) {
      if (isRecording) {
        recordedEvents.push({ type: 'off', note: noteNumber, velocity, time: performance.now() - recordStartTime });
      }
      localNoteOff(noteNumber);
    }
  }

  function connectInput(input) {
    if (currentInput) currentInput.onmidimessage = null;
    currentInput = input;
    if (input) {
      input.onmidimessage = onMIDIMessage;
      statusEl.textContent = `MIDI: ${input.name}`;
      statusEl.className = 'connected';
    }
  }

  function populateDevices() {
    if (!midiAccess) return;
    const inputs = Array.from(midiAccess.inputs.values());
    deviceSelect.innerHTML = '<option value="">-- MIDI --</option>';
    inputs.forEach(input => {
      const opt = document.createElement('option');
      opt.value = input.id;
      opt.textContent = input.name || input.id;
      deviceSelect.appendChild(opt);
    });
    if (inputs.length === 0) {
      statusEl.textContent = 'MIDI: 없음';
      statusEl.className = 'disconnected';
    } else if (!currentInput) {
      connectInput(inputs[0]);
      deviceSelect.value = inputs[0].id;
    }
  }

  deviceSelect.addEventListener('change', () => {
    if (!midiAccess) return;
    const id = deviceSelect.value;
    if (!id) {
      connectInput(null);
      statusEl.textContent = 'MIDI: 선택 안 됨';
      statusEl.className = 'disconnected';
      return;
    }
    const input = midiAccess.inputs.get(id);
    if (input) connectInput(input);
  });

  async function initMIDI() {
    if (!navigator.requestMIDIAccess) {
      statusEl.textContent = 'MIDI: 미지원';
      statusEl.className = 'disconnected';
      return;
    }
    try {
      midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      midiAccess.onstatechange = () => populateDevices();
      populateDevices();
    } catch (err) {
      statusEl.textContent = 'MIDI: 접근 거부';
      statusEl.className = 'disconnected';
    }
  }

  // --- Recording & Replay ---
  const btnRec = document.getElementById('btn-rec');
  const btnPlay = document.getElementById('btn-play');
  const btnStop = document.getElementById('btn-stop');
  const btnDownload = document.getElementById('btn-download');
  const fileInput = document.getElementById('file-input');

  function toggleRecording() {
    if (isPlaying) return;
    isRecording = !isRecording;
    if (isRecording) {
      recordedEvents = [];
      recordStartTime = performance.now();
      btnRec.classList.add('recording');
      btnPlay.disabled = true;
    } else {
      btnRec.classList.remove('recording');
      btnPlay.disabled = recordedEvents.length === 0;
    }
  }

  function startReplay() {
    if (isRecording || isPlaying || recordedEvents.length === 0) return;
    isPlaying = true;
    btnPlay.classList.add('playing');
    btnPlay.disabled = true;
    btnRec.disabled = true;
    btnStop.disabled = false;

    for (const evt of recordedEvents) {
      const tid = setTimeout(() => {
        if (!isPlaying) return;
        if (evt.type === 'on') {
          localNoteOn(evt.note, evt.velocity);
        } else {
          localNoteOff(evt.note);
        }
      }, evt.time);
      replayTimeouts.push(tid);
    }

    const lastTime = recordedEvents[recordedEvents.length - 1].time;
    replayTimeouts.push(setTimeout(() => stopReplay(), lastTime + 100));
  }

  function stopReplay() {
    if (!isPlaying) return;
    isPlaying = false;
    for (const tid of replayTimeouts) clearTimeout(tid);
    replayTimeouts = [];

    // Release all local active notes
    for (const key of Object.keys(activeNotes)) {
      if (key.startsWith(LOCAL_USER_ID + '-')) {
        const noteNumber = parseInt(key.split('-').pop());
        unhighlightKey(noteNumber);
        playNoteOff(noteNumber);
        delete activeNotes[key];
      }
    }

    btnPlay.classList.remove('playing');
    btnPlay.disabled = recordedEvents.length === 0;
    btnRec.disabled = false;
    btnStop.disabled = true;
  }

  function downloadRecording() {
    if (recordedEvents.length === 0) return;
    const blob = new Blob([JSON.stringify(recordedEvents, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'midi-recording.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function loadRecording(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (!Array.isArray(data) || data.length === 0) return;
        const valid = data.every(evt =>
          (evt.type === 'on' || evt.type === 'off') &&
          typeof evt.note === 'number' && typeof evt.time === 'number'
        );
        if (!valid) return;
        if (isPlaying) stopReplay();
        if (isRecording) toggleRecording();
        recordedEvents = data;
        btnPlay.disabled = false;
      } catch (err) {
        console.error('Failed to load recording:', err);
      }
    };
    reader.readAsText(file);
  }

  btnRec.addEventListener('click', toggleRecording);
  btnPlay.addEventListener('click', startReplay);
  btnStop.addEventListener('click', stopReplay);
  btnDownload.addEventListener('click', downloadRecording);
  fileInput.addEventListener('change', (e) => {
    if (e.target.files[0]) {
      loadRecording(e.target.files[0]);
      e.target.value = '';
    }
  });

  // --- Metronome ---
  const btnMetro = document.getElementById('btn-metro');
  const bpmInput = document.getElementById('bpm-input');
  const timeSigSelect = document.getElementById('time-sig');
  const beatContainer = document.getElementById('beat-indicators');

  let metronomeOn = false;
  let metronomeInterval = null;
  let currentBeat = 0;
  let beatsPerMeasure = 4;

  function buildBeatDots() {
    beatContainer.innerHTML = '';
    for (let i = 0; i < beatsPerMeasure; i++) {
      const dot = document.createElement('span');
      dot.className = 'beat-dot';
      dot.dataset.beat = i;
      beatContainer.appendChild(dot);
    }
  }
  buildBeatDots();

  function playClick(isDownbeat) {
    if (Tone.context.state !== 'running') Tone.context.resume();
    const freq = isDownbeat ? 1000 : 800;
    const duration = isDownbeat ? 0.05 : 0.03;
    const osc = new Tone.Oscillator(freq, 'sine').connect(metronomeGain);
    osc.start(Tone.now());
    osc.stop(Tone.now() + duration);
    setTimeout(() => osc.dispose(), 200);
  }

  function updateBeatIndicator(beat) {
    beatContainer.querySelectorAll('.beat-dot').forEach((dot, i) => {
      dot.classList.remove('active', 'downbeat');
      if (i === beat) dot.classList.add(beat === 0 ? 'downbeat' : 'active');
    });
  }

  function startMetronome() {
    const bpm = parseInt(bpmInput.value) || 120;
    const intervalMs = 60000 / bpm;
    currentBeat = 0;
    playClick(true);
    updateBeatIndicator(0);
    currentBeat = 1;
    metronomeInterval = setInterval(() => {
      playClick(currentBeat === 0);
      updateBeatIndicator(currentBeat);
      currentBeat = (currentBeat + 1) % beatsPerMeasure;
    }, intervalMs);
  }

  function stopMetronome() {
    if (metronomeInterval) { clearInterval(metronomeInterval); metronomeInterval = null; }
    currentBeat = 0;
    beatContainer.querySelectorAll('.beat-dot').forEach(dot => dot.classList.remove('active', 'downbeat'));
  }

  function restartMetronome() { if (metronomeOn) { stopMetronome(); startMetronome(); } }

  btnMetro.addEventListener('click', () => {
    metronomeOn = !metronomeOn;
    btnMetro.classList.toggle('active', metronomeOn);
    if (metronomeOn) {
      if (Tone.context.state !== 'running') Tone.context.resume();
      startMetronome();
    } else stopMetronome();
  });

  timeSigSelect.addEventListener('change', () => {
    beatsPerMeasure = parseInt(timeSigSelect.value);
    buildBeatDots();
    restartMetronome();
  });

  bpmInput.addEventListener('change', () => {
    let val = parseInt(bpmInput.value);
    if (isNaN(val)) val = 120;
    bpmInput.value = Math.max(40, Math.min(240, val));
    restartMetronome();
  });

  bpmInput.addEventListener('input', () => {
    clearTimeout(bpmInput._debounce);
    bpmInput._debounce = setTimeout(() => {
      let val = parseInt(bpmInput.value);
      if (isNaN(val) || val < 40 || val > 240) return;
      restartMetronome();
    }, 300);
  });

  // --- Volume Controls ---
  const volPiano = document.getElementById('vol-piano');
  const volMetro = document.getElementById('vol-metro');
  volPiano.addEventListener('input', () => { pianoGain.gain.value = volPiano.value / 100; });
  volMetro.addEventListener('input', () => { metronomeGain.gain.value = volMetro.value / 100; });

  // --- Mouse/Touch interaction ---
  function getNotFromEvent(e) {
    const el = e.target.closest('.key');
    if (!el) return null;
    return parseInt(el.dataset.note);
  }

  let pointerDown = false;
  let pointerNotes = new Set();

  function handlePointerNoteOn(noteNumber) {
    if (pointerNotes.has(noteNumber)) {
      handlePointerNoteOff(noteNumber);
    }
    pointerNotes.add(noteNumber);
    const velocity = 80;
    if (isRecording) {
      if (recordedEvents.length === 0) recordStartTime = performance.now();
      recordedEvents.push({ type: 'on', note: noteNumber, velocity, time: performance.now() - recordStartTime });
    }
    localNoteOn(noteNumber, velocity);
  }

  function handlePointerNoteOff(noteNumber) {
    if (!pointerNotes.has(noteNumber)) return;
    pointerNotes.delete(noteNumber);
    if (isRecording) {
      recordedEvents.push({ type: 'off', note: noteNumber, velocity: 0, time: performance.now() - recordStartTime });
    }
    localNoteOff(noteNumber);
  }

  function releaseAllPointerNotes() {
    for (const n of pointerNotes) {
      if (isRecording) {
        recordedEvents.push({ type: 'off', note: n, velocity: 0, time: performance.now() - recordStartTime });
      }
      localNoteOff(n);
    }
    pointerNotes.clear();
  }

  pianoEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pointerDown = true;
    const note = getNotFromEvent(e);
    if (note != null) handlePointerNoteOn(note);
  });

  pianoEl.addEventListener('pointermove', (e) => {
    if (!pointerDown) return;
    const note = getNotFromEvent(e);
    if (note != null) {
      for (const n of pointerNotes) { if (n !== note) handlePointerNoteOff(n); }
      handlePointerNoteOn(note);
    }
  });

  pianoEl.addEventListener('pointerup', () => { pointerDown = false; releaseAllPointerNotes(); });
  pianoEl.addEventListener('pointerleave', () => { pointerDown = false; releaseAllPointerNotes(); });
  pianoEl.addEventListener('pointercancel', () => { pointerDown = false; releaseAllPointerNotes(); });
  pianoEl.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  pianoEl.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

  // --- Init ---
  function init() {
    buildPiano();
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    if (!samplerReady) {
      const loadingEl = document.createElement('div');
      loadingEl.id = 'sample-loading';
      loadingEl.textContent = '피아노 샘플 로딩 중...';
      loadingEl.style.cssText =
        'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);' +
        'background:rgba(0,0,0,0.8);color:#4fc3f7;padding:16px 32px;' +
        'border-radius:8px;font-size:16px;z-index:1000;';
      document.body.appendChild(loadingEl);
    }

    document.addEventListener('click', () => Tone.start(), { once: true });
    document.addEventListener('keydown', () => Tone.start(), { once: true });

    initMIDI();
    requestAnimationFrame(render);
  }

  init();

  // --- Public API ---
  return {
    addActiveNote,
    removeActiveNote,
    setLocalColor(color) { localColor = color; },
    set onLocalNoteOn(fn) { onLocalNoteOn = fn; },
    set onLocalNoteOff(fn) { onLocalNoteOff = fn; },
  };
})();

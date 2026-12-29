'use strict';

const api = window.primePublic;
const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

const state = {
  expanded: false,
  closingTimer: null,
  tab: 'ai',
  alphaAvailable: false,
  ignitionDismissed: false,
  igniting: false,
  rpmTimer: null,
  audioFadeTimer: null,
  activeReqId: null,
  streamingText: '',
  lastReply: '',
  listening: false,
  speakReplies: true,
  speechRunId: 0,
  speechQueue: [],
  speechPlaying: false,
  speechStreamBuf: ''
};

/* ---------- Living Eyes ---------- */
function setPupilOffset(dx, dy) {
  const mx = (Math.max(-1, Math.min(1, dx)) * 3.8).toFixed(2);
  const my = (Math.max(-1, Math.min(1, dy)) * 4.5).toFixed(2);
  const t = `translate(${mx}px, ${my}px)`;
  if ($('pupil-left')) $('pupil-left').style.transform = t;
  if ($('pupil-right')) $('pupil-right').style.transform = t;
}

function blinkOnce() {
  const l = $('eye-left');
  const r = $('eye-right');
  if (!l || !r) return;
  l.classList.add('blink');
  r.classList.add('blink');
  setTimeout(() => { l.classList.remove('blink'); r.classList.remove('blink'); }, 135);
}

(function scheduleBlink() {
  setTimeout(() => {
    if (!state.listening) blinkOnce();
    scheduleBlink();
  }, 2800 + Math.random() * 3400);
})();

function flashHappy() {
  const w = $('mascot-wrap');
  if (!w) return;
  w.classList.add('happy');
  setTimeout(() => w.classList.remove('happy'), 620);
}

/* ---------- Speedometer / Tachometer Cluster ---------- */
function buildSpeedoTicks() {
  const host = $('sp-ticks');
  const nums = $('sp-nums');
  if (!host || host.childNodes.length) return;
  const ns = 'http://www.w3.org/2000/svg';
  for (let i = 0; i <= 40; i++) {
    const pct = i / 40;
    const deg = -135 + pct * 270;
    const rad = (deg - 90) * (Math.PI / 180);
    const isMajor = i % 4 === 0;
    const isRed = pct >= 0.8;
    const rOuter = 94;
    const rInner = isMajor ? 84 : 88.5;
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', (120 + rInner * Math.cos(rad)).toFixed(1));
    line.setAttribute('y1', (120 + rInner * Math.sin(rad)).toFixed(1));
    line.setAttribute('x2', (120 + rOuter * Math.cos(rad)).toFixed(1));
    line.setAttribute('y2', (120 + rOuter * Math.sin(rad)).toFixed(1));
    line.setAttribute('class', `sp-tick${isMajor ? ' major' : ''}${isRed ? ' red' : ''}`);
    host.appendChild(line);

    if (nums && isMajor && i % 8 === 0) {
      const t = document.createElementNS(ns, 'text');
      t.setAttribute('x', (120 + 73.5 * Math.cos(rad)).toFixed(1));
      t.setAttribute('y', (120 + 73.5 * Math.sin(rad)).toFixed(1));
      if (isRed) t.setAttribute('class', 'red');
      t.textContent = String(i / 4);
      nums.appendChild(t);
    }
  }
}

function setSpeedoRpm(rpm) {
  const clamped = Math.max(0, Math.min(10000, Math.round(Number(rpm) || 0)));
  const pct = clamped / 10000;
  const deg = -135 + pct * 270;
  if ($('ign-needle')) $('ign-needle').style.transform = `rotate(${deg.toFixed(1)}deg)`;
  if ($('ign-tach-arc')) $('ign-tach-arc').style.strokeDashoffset = (635 - pct * 476).toFixed(1);
  if ($('ign-rpm-val')) $('ign-rpm-val').textContent = clamped.toLocaleString('en-US');
}

function stopSpeedoTimer() {
  if (state.rpmTimer) { clearInterval(state.rpmTimer); state.rpmTimer = null; }
}

function playEngineAudio() {
  const audio = $('engine-audio');
  if (!audio) return;
  if (state.audioFadeTimer) { clearInterval(state.audioFadeTimer); state.audioFadeTimer = null; }
  try {
    audio.pause();
    audio.currentTime = 0;
    audio.volume = 0.85;
    audio.play().catch(() => {});
    setTimeout(() => {
      let vol = audio.volume;
      state.audioFadeTimer = setInterval(() => {
        vol = Math.max(0, vol - 0.09);
        audio.volume = vol;
        if (vol <= 0.02) { clearInterval(state.audioFadeTimer); state.audioFadeTimer = null; audio.pause(); }
      }, 90);
    }, 5500);
  } catch { /* ignore */ }
}

function showIgnitionOverlay() {
  const ov = $('ignition-overlay');
  if (!ov) return;
  buildSpeedoTicks();
  stopSpeedoTimer();
  ov.classList.remove('closing', 'starting', 'ready');
  ov.hidden = false;
  setSpeedoRpm(0);
  $('ign-gear').textContent = 'P · STANDBY';
  $('ign-status').textContent = 'Tap to fire up PRIME Alpha';
}

function dismissIgnitionOverlay(markDismissed = true) {
  const ov = $('ignition-overlay');
  if (!ov || ov.hidden) return;
  stopSpeedoTimer();
  if (markDismissed) state.ignitionDismissed = true;
  ov.classList.add('closing');
  setTimeout(() => {
    ov.hidden = true;
    ov.classList.remove('closing', 'starting', 'ready');
    setSpeedoRpm(0);
    if (state.expanded && state.tab === 'ai') { try { $('ai-input').focus(); } catch {} }
  }, 240);
}

async function triggerEngineIgnition() {
  if (state.igniting) return;
  buildSpeedoTicks();
  stopSpeedoTimer();
  const ov = $('ignition-overlay');
  state.igniting = true;
  playEngineAudio();
  ov.classList.remove('closing', 'ready');
  ov.classList.add('starting');
  $('ign-gear').textContent = 'S · CRANKING';
  $('ign-status').textContent = 'Starting PRIME Alpha…';

  let tick = 0;
  setSpeedoRpm(1800);
  state.rpmTimer = setInterval(() => {
    tick += 1;
    if (tick <= 6) setSpeedoRpm(1800 + tick * 1100);
    else if (tick <= 10) setSpeedoRpm(8400 - (tick - 6) * 980);
    else setSpeedoRpm(4200 + Math.round(Math.sin(tick * 0.7) * 650));
  }, 190);

  try {
    const res = await api.request('alpha.start');
    stopSpeedoTimer();
    if (res && res.status) updateRuntimeUi(res.status);
    if (res && res.started) {
      ov.classList.remove('starting');
      ov.classList.add('ready');
      setSpeedoRpm(9200);
      $('ign-gear').textContent = 'D · ONLINE';
      $('ign-status').textContent = 'PRIME Alpha Online';
      flashHappy();
      setTimeout(() => { state.igniting = false; dismissIgnitionOverlay(false); }, 680);
      return;
    }
    ov.classList.remove('starting');
    setSpeedoRpm(0);
    $('ign-gear').textContent = 'P · STANDBY';
    $('ign-status').textContent = (res && res.reason) || 'PRIME Alpha not installed.';
  } catch (err) {
    stopSpeedoTimer();
    ov.classList.remove('starting');
    setSpeedoRpm(0);
    $('ign-gear').textContent = 'P · STANDBY';
    $('ign-status').textContent = (err && err.message) || 'Could not start PRIME Alpha.';
  } finally {
    if (!ov.classList.contains('ready')) state.igniting = false;
  }
}

function updateRuntimeUi(status) {
  state.alphaAvailable = Boolean(status && status.available);
  $('ai-dot').classList.toggle('ready', state.alphaAvailable);
  $('ai-runtime-status').textContent = state.alphaAvailable
    ? 'PRIME Alpha · Ready'
    : `PRIME Alpha · ${(status && status.state) || 'Stopped'}`;
  $('btn-start-ai').hidden = state.alphaAvailable;
}

/* ---------- Streaming Voice Output ---------- */
function stopTts() {
  state.speechRunId += 1;
  state.speechQueue = [];
  state.speechPlaying = false;
  state.speechStreamBuf = '';
  const a = $('tts-audio');
  if (a) { try { a.pause(); a.currentTime = 0; } catch {} }
}

function cleanSpeech(text) {
  return String(text || '')
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '')
    .replace(/[*_`#>~•·]+/g, ' ')
    .replace(/,{2,}/g, ', ')
    .replace(/\.{2,}/g, '. ')
    .replace(/\bAI\b/g, 'A I')
    .replace(/\s+/g, ' ')
    .trim();
}

function playDataUrl(dataUrl, runId) {
  return new Promise((resolve) => {
    if (runId !== state.speechRunId) { resolve(); return; }
    const a = $('tts-audio');
    const done = () => { a.removeEventListener('ended', done); a.removeEventListener('error', done); resolve(); };
    a.addEventListener('ended', done, { once: true });
    a.addEventListener('error', done, { once: true });
    a.src = dataUrl;
    a.volume = 0.96;
    a.play().catch(done);
  });
}

async function pumpSpeech(runId) {
  if (state.speechPlaying || runId !== state.speechRunId) return;
  state.speechPlaying = true;
  try {
    while (state.speechQueue.length && runId === state.speechRunId) {
      const item = state.speechQueue.shift();
      let res = null;
      try { res = await item.promise; } catch { res = null; }
      if (runId !== state.speechRunId) break;
      if (res && res.ok && res.dataUrl && /^data:audio\/(?:wav|mpeg|mp3);base64,/i.test(res.dataUrl)) {
        await playDataUrl(res.dataUrl, runId);
      }
    }
  } finally {
    if (runId === state.speechRunId) state.speechPlaying = false;
  }
}

function enqueueSentence(raw, force = false) {
  if (!force && !state.speakReplies) return;
  const clean = cleanSpeech(raw);
  if (clean.length < 2) return;
  const runId = state.speechRunId;
  state.speechQueue.push({
    promise: api.request('tts.speak', { text: clean }).catch(() => null)
  });
  void pumpSpeech(runId);
}

function speakText(text, force = false) {
  stopTts();
  const sentences = String(text || '').match(/[^.!?]+[.!?]*/g) || [String(text || '')];
  for (const s of sentences) enqueueSentence(s, force);
}

/* ---------- Expand / Collapse ---------- */
async function setExpanded(open, tab = state.tab) {
  if (state.closingTimer) { clearTimeout(state.closingTimer); state.closingTimer = null; }
  const bubble = $('bubble');
  state.tab = tab;
  document.querySelectorAll('.b-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.b-view').forEach((v) => { v.hidden = v.id !== `view-${tab}`; });

  if (open) {
    state.expanded = true;
    await api.setExpanded(true);
    if (!state.expanded) return;
    requestAnimationFrame(() => {
      bubble.classList.remove('closing');
      bubble.hidden = false;
      if (!state.alphaAvailable && !state.ignitionDismissed && !state.igniting) showIgnitionOverlay();
      if (tab === 'notes') void refreshNotes();
      if (tab === 'ai' && $('ignition-overlay').hidden) setTimeout(() => { try { $('ai-input').focus(); } catch {} }, 80);
    });
  } else {
    state.expanded = false;
    void stopVoice();
    if (bubble.hidden) { void api.setExpanded(false); return; }
    bubble.classList.add('closing');
    state.closingTimer = setTimeout(() => {
      state.closingTimer = null;
      bubble.hidden = true;
      bubble.classList.remove('closing');
      void api.setExpanded(false);
    }, 180);
  }
}

/* ---------- Notes ---------- */
async function refreshNotes() {
  const res = await api.request('notes.list');
  const list = $('notes-list');
  list.replaceChildren();
  const notes = (res && res.notes) || [];
  if (!notes.length) {
    list.append(el('div', 'b-empty', 'No notes yet. Add one above or say "note call Mom".'));
    return;
  }
  for (const n of notes) {
    const row = el('div', 'b-item');
    const main = el('div', 'b-item-main');
    const title = el('div', `b-item-title${n.done ? ' done' : ''}`, n.text);
    title.style.cursor = 'pointer';
    title.addEventListener('click', async () => { await api.request('notes.update', { id: n.id, done: !n.done }); void refreshNotes(); });
    main.append(title);
    const del = el('button', 'b-x', '×');
    del.type = 'button';
    del.addEventListener('click', async () => { await api.request('notes.delete', { id: n.id }); void refreshNotes(); });
    row.append(main, del);
    list.append(row);
  }
}

/* ---------- Commands & Chat ---------- */
async function runInput(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return;
  if (!state.expanded || state.tab !== 'ai') await setExpanded(true, 'ai');
  $('ai-input').value = '';
  const cmd = await api.request('command.parse', { text });
  const reply = (msg, speak = true) => {
    state.lastReply = msg;
    $('ai-output').textContent = msg;
    if (speak) speakText(msg);
  };

  if (cmd.type === 'time') return reply(`It is ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}.`);
  if (cmd.type === 'date') return reply(`Today is ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`);
  if (cmd.type === 'battery') {
    const info = await api.request('system.info');
    return reply(`Battery: ${(info.battery && info.battery.statusText) || 'AC Power'}.`);
  }
  if (cmd.type === 'volume_mute') { await api.request('system.setMuted', { muted: cmd.muted }); return reply(cmd.muted ? 'Muted.' : 'Unmuted.'); }
  if (cmd.type === 'volume_set') { await api.request('system.setVolume', { level: cmd.level }); return reply(`Volume set to ${cmd.level}%.`); }
  if (cmd.type === 'volume_step') {
    const info = await api.request('system.info');
    const next = Math.max(0, Math.min(100, (info.volume && typeof info.volume.level === 'number' ? info.volume.level : 50) + cmd.delta));
    await api.request('system.setVolume', { level: next });
    return reply(`Volume ${next}%.`);
  }
  if (cmd.type === 'media') { await api.request('system.mediaKey', { action: cmd.action }); return reply(`Media: ${cmd.action.replace('_', ' ')}.`); }
  if (cmd.type === 'open_app') {
    const res = await api.request('command.openApp', { app: cmd.app });
    return reply(res && res.ok ? `Opened ${res.label}.` : ((res && res.error) || 'Could not open app.'));
  }
  if (cmd.type === 'note_add') { await api.request('notes.add', { text: cmd.text }); void refreshNotes(); return reply(`Saved note: "${cmd.text}".`); }
  if (cmd.type === 'open_tab') return setExpanded(true, 'notes');
  if (cmd.type === 'collapse') return setExpanded(false);

  // Chat via PRIME Alpha
  stopTts();
  state.streamingText = '';
  const reqId = `req_${Date.now().toString(36)}`;
  state.activeReqId = reqId;
  $('btn-send').disabled = true;
  $('output-wrap').classList.add('thinking');
  $('ai-output').textContent = 'Thinking…';
  try {
    const res = await api.request('chat.send', { text: cmd.prompt || text, requestId: reqId });
    state.lastReply = (res && res.text) || 'Done.';
    $('ai-output').textContent = state.lastReply;
    if (state.speechStreamBuf.trim()) {
      enqueueSentence(state.speechStreamBuf);
      state.speechStreamBuf = '';
    } else if (!state.speechQueue.length && !state.speechPlaying) {
      speakText(state.lastReply);
    }
    flashHappy();
  } catch (err) {
    reply((err && err.message) || 'Could not reach PRIME Alpha.', false);
  } finally {
    $('output-wrap').classList.remove('thinking');
    $('btn-send').disabled = false;
    state.activeReqId = null;
  }
}

/* ---------- Offline Voice ---------- */
async function startVoice() {
  if (!state.expanded || state.tab !== 'ai') await setExpanded(true, 'ai');
  if (state.listening) return;
  state.listening = true;
  $('voice-bar').hidden = false;
  $('voice-status').textContent = 'Listening…';
  $('mascot-wrap').classList.add('listening');
  try {
    const res = await api.request('voice.listen', { timeoutSeconds: 8 });
    if (state.listening && res && res.ok && res.text) {
      $('voice-bar').hidden = true;
      state.listening = false;
      $('mascot-wrap').classList.remove('listening');
      await runInput(res.text);
      return;
    }
    $('voice-status').textContent = (res && res.error) || 'Could not hear speech.';
  } finally {
    state.listening = false;
    $('mascot-wrap').classList.remove('listening');
  }
}

async function stopVoice() {
  state.listening = false;
  try { await api.request('voice.stop'); } catch { /* ignore */ }
  $('voice-bar').hidden = true;
  $('mascot-wrap').classList.remove('listening');
}

/* ---------- Mascot Drag vs Click ---------- */
let dragging = false;
let moved = false;
let sx = 0;
let sy = 0;
$('mascot-wrap').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  dragging = true; moved = false; sx = e.screenX; sy = e.screenY;
  $('mascot-wrap').setPointerCapture(e.pointerId);
});
$('mascot-wrap').addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.screenX - sx;
  const dy = e.screenY - sy;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
  if (moved) { sx = e.screenX; sy = e.screenY; api.moveBy(dx, dy); }
});
$('mascot-wrap').addEventListener('pointerup', () => {
  const wasClick = dragging && !moved;
  dragging = false;
  if (wasClick) void setExpanded(!state.expanded);
});

/* ---------- Events ---------- */
document.querySelectorAll('.b-tab').forEach((b) => b.addEventListener('click', () => void setExpanded(true, b.dataset.tab)));
$('btn-collapse').addEventListener('click', () => void setExpanded(false));
$('btn-engine-start').addEventListener('click', () => void triggerEngineIgnition());
$('btn-ign-skip').addEventListener('click', () => dismissIgnitionOverlay(true));
$('btn-start-ai').addEventListener('click', () => showIgnitionOverlay());
$('btn-speak-last').addEventListener('click', () => speakText(state.lastReply || 'Hi, I am PRIME.', true));
$('btn-mic').addEventListener('click', () => void (state.listening ? stopVoice() : startVoice()));
$('btn-voice-stop').addEventListener('click', () => void stopVoice());
$('ai-form').addEventListener('submit', (e) => { e.preventDefault(); void runInput($('ai-input').value); });
document.querySelectorAll('.b-chip[data-cmd]').forEach((b) => b.addEventListener('click', () => void runInput(b.dataset.cmd)));
$('note-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('note-input').value.trim();
  if (!v) return;
  $('note-input').value = '';
  await api.request('notes.add', { text: v });
  flashHappy();
  void refreshNotes();
});

api.onCursor(({ dx, dy }) => { if (!state.listening) setPupilOffset(dx, dy); });
api.onOpenTab(({ tab, voice }) => { void setExpanded(true, tab || 'ai'); if (voice) void startVoice(); });
api.onEvent((ev) => {
  if (!ev || !ev.name) return;
  if (ev.name === 'alpha.state') updateRuntimeUi(ev);
  if (ev.name === 'chat.token' && state.activeReqId && ev.requestId === state.activeReqId) {
    const chunk = String(ev.token || '');
    state.streamingText += chunk;
    $('ai-output').textContent = state.streamingText;
    state.speechStreamBuf += chunk;
    const m = state.speechStreamBuf.match(/^([\s\S]{14,}?(?:[.!?]+(?:\s+|$)|\n+))([\s\S]*)$/);
    if (m) {
      enqueueSentence(m[1].trim());
      state.speechStreamBuf = m[2];
    }
  }
});

(async () => {
  buildSpeedoTicks();
  try {
    const st = await api.request('app.status');
    if (st && st.alpha) updateRuntimeUi(st.alpha);
  } catch { /* ignore */ }
})();

'use strict';

/**
 * Single place to update when publishing a new GitHub Release installer.
 * Keep URLs strictly HTTPS pointing to your official GitHub Releases page.
 */
const DOWNLOAD_CONFIG = Object.freeze({
  version: 'v1.0.0',
  sizeLabel: 'Windows x64 Installer',
  downloadUrl: '', // Example: 'https://github.com/<you>/<repo>/releases/download/v1.0.0/PRIME-Setup-1.0.0-x64.exe'
  releasePageUrl: '', // Example: 'https://github.com/<you>/<repo>/releases/tag/v1.0.0'
  sha256: '', // Paste output of: Get-FileHash .\PRIME-Setup-1.0.0-x64.exe -Algorithm SHA256
  checksumCommand: 'Get-FileHash .\\PRIME-Setup-1.0.0-x64.exe -Algorithm SHA256'
});

const SHOTS = Object.freeze({
  chat: {
    src: './assets/screens/companion-chat.png',
    alt: 'PRIME v1.0 companion chat popup showing Ask and Notes tabs and PRIME Alpha status',
    cap: 'Floating companion expanded with frosty glass Ask & Notes tabs and PRIME Alpha status.'
  },
  idle: {
    src: './assets/screens/speedo-idle.png',
    alt: 'PRIME v1.0 speedometer ignition screen in standby mode at 0 RPM',
    cap: 'Speedometer ignition at standby — PRIME Alpha stays asleep until you press Start.'
  },
  crank: {
    src: './assets/screens/speedo-crank.png',
    alt: 'PRIME v1.0 speedometer ignition screen cranking with live gradient arc sweep',
    cap: 'Live RPM sweep and gradient tachometer arc while PRIME Alpha spins up.'
  },
  ready: {
    src: './assets/screens/speedo-ready.png',
    alt: 'PRIME v1.0 speedometer ignition screen online and ready',
    cap: 'Ignition complete — PRIME Alpha switches online and smoothly opens your chat.'
  }
});

const $ = (id) => document.getElementById(id);

/* Theme toggle */
(function initTheme() {
  const root = document.documentElement;
  const saved = (() => {
    try { return localStorage.getItem('prime-theme'); } catch { return null; }
  })();
  if (saved === 'light' || saved === 'dark') root.setAttribute('data-theme', saved);

  const btn = $('theme-toggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('prime-theme', next); } catch { /* ignore */ }
  });
})();

/* Mobile navigation */
(function initMenu() {
  const btn = $('menu-toggle');
  const nav = $('nav-links');
  if (!btn || !nav) return;
  btn.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  nav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      nav.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
  });
})();

/* Speedometer ticks + interactive preview */
(function initSpeedometerDemo() {
  const ticksHost = $('demo-ticks');
  const numsHost = $('demo-nums');
  const needle = $('demo-needle');
  const arc = $('demo-arc');
  const rpmEl = $('demo-rpm');
  const gearEl = $('demo-gear');
  const statusEl = $('demo-status');
  const card = $('demo-card');
  const audio = $('demo-audio');
  const soundToggle = $('demo-sound-toggle');

  if (ticksHost && !ticksHost.childNodes.length) {
    const ns = 'http://www.w3.org/2000/svg';
    for (let i = 0; i <= 40; i++) {
      const pct = i / 40;
      const deg = -135 + pct * 270;
      const rad = (deg - 90) * (Math.PI / 180);
      const major = i % 4 === 0;
      const red = pct >= 0.8;
      const rOut = 94;
      const rIn = major ? 84 : 88.5;
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', (120 + rIn * Math.cos(rad)).toFixed(1));
      line.setAttribute('y1', (120 + rIn * Math.sin(rad)).toFixed(1));
      line.setAttribute('x2', (120 + rOut * Math.cos(rad)).toFixed(1));
      line.setAttribute('y2', (120 + rOut * Math.sin(rad)).toFixed(1));
      line.setAttribute('class', `sp-tick${major ? ' major' : ''}${red ? ' red' : ''}`);
      ticksHost.appendChild(line);

      if (numsHost && major && i % 8 === 0) {
        const text = document.createElementNS(ns, 'text');
        text.setAttribute('x', (120 + 73.5 * Math.cos(rad)).toFixed(1));
        text.setAttribute('y', (120 + 73.5 * Math.sin(rad)).toFixed(1));
        if (red) text.setAttribute('class', 'red');
        text.textContent = String(i / 4);
        numsHost.appendChild(text);
      }
    }
  }

  let timer = null;
  let running = false;

  function setRpm(val) {
    const rpm = Math.max(0, Math.min(10000, Math.round(val)));
    const pct = rpm / 10000;
    if (needle) needle.style.transform = `rotate(${(-135 + pct * 270).toFixed(1)}deg)`;
    if (arc) arc.style.strokeDashoffset = (635 - pct * 476).toFixed(1);
    if (rpmEl) rpmEl.textContent = rpm.toLocaleString('en-US');
  }

  function reset() {
    if (timer) { clearInterval(timer); timer = null; }
    running = false;
    if (audio) { try { audio.pause(); audio.currentTime = 0; } catch { /* ignore */ } }
    if (card) card.classList.remove('cranking', 'online');
    setRpm(0);
    if (gearEl) gearEl.textContent = 'P · STANDBY';
    if (statusEl) statusEl.textContent = 'Tap to preview ignition';
  }

  function start() {
    if (running) return;
    running = true;
    if (card) { card.classList.remove('online'); card.classList.add('cranking'); }
    if (gearEl) gearEl.textContent = 'S · CRANKING';
    if (statusEl) statusEl.textContent = 'Cranking V12 · Loading PRIME Alpha…';
    if (audio && soundToggle && soundToggle.checked) {
      try {
        audio.currentTime = 0;
        audio.volume = 0.72;
        audio.play().catch(() => {});
      } catch { /* ignore */ }
    }
    let step = 0;
    setRpm(1800);
    timer = setInterval(() => {
      step += 1;
      if (step <= 6) {
        setRpm(1800 + step * 1120);
      } else if (step <= 11) {
        setRpm(8500 - (step - 6) * 850);
      } else {
        clearInterval(timer);
        timer = null;
        if (card) { card.classList.remove('cranking'); card.classList.add('online'); }
        setRpm(9200);
        if (gearEl) gearEl.textContent = 'D · ONLINE';
        if (statusEl) statusEl.textContent = 'PRIME Alpha Online';
        running = false;
      }
    }, 180);
  }

  const startBtn = $('demo-start-btn');
  const dialBtn = $('demo-dial-btn');
  const resetBtn = $('demo-reset-btn');
  if (startBtn) startBtn.addEventListener('click', start);
  if (dialBtn) dialBtn.addEventListener('click', start);
  if (resetBtn) resetBtn.addEventListener('click', reset);
})();

/* Screenshot switcher */
(function initShowcase() {
  const buttons = document.querySelectorAll('.tab-btn[data-shot]');
  const img = $('shot-img');
  const cap = $('shot-cap');
  if (!buttons.length || !img || !cap) return;

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-shot');
      const shot = SHOTS[key];
      if (!shot) return;
      buttons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      img.setAttribute('src', shot.src);
      img.setAttribute('alt', shot.alt);
      cap.textContent = shot.cap;
    });
  });
})();

/* Download config + safe HTTPS enforcement */
(function initDownload() {
  const versionEl = $('dl-version');
  const sizeEl = $('dl-size');
  const dlBtn = $('dl-btn');
  const repoBtn = $('dl-repo-btn');
  const noteEl = $('dl-note');
  const shaCmdEl = $('sha-cmd');
  const shaValEl = $('sha-val');
  const copyBtn = $('copy-sha-btn');

  if (versionEl) versionEl.textContent = DOWNLOAD_CONFIG.version;
  if (sizeEl) sizeEl.textContent = DOWNLOAD_CONFIG.sizeLabel;
  if (shaCmdEl) shaCmdEl.textContent = DOWNLOAD_CONFIG.checksumCommand;

  const isHttps = (url) => typeof url === 'string' && /^https:\/\/github\.com\//i.test(url.trim());

  if (dlBtn) {
    if (isHttps(DOWNLOAD_CONFIG.downloadUrl)) {
      dlBtn.setAttribute('href', DOWNLOAD_CONFIG.downloadUrl.trim());
      dlBtn.textContent = `Download ${DOWNLOAD_CONFIG.version}`;
      if (noteEl) noteEl.textContent = 'Direct HTTPS download from official GitHub Releases.';
    } else {
      dlBtn.setAttribute('aria-disabled', 'true');
      dlBtn.textContent = 'Release Coming Soon';
      if (noteEl) noteEl.textContent = 'Upload PRIME-Setup-1.0.0-x64.exe to GitHub Releases and set DOWNLOAD_CONFIG.downloadUrl in docs/app.js.';
    }
  }

  if (repoBtn && isHttps(DOWNLOAD_CONFIG.releasePageUrl)) {
    repoBtn.setAttribute('href', DOWNLOAD_CONFIG.releasePageUrl.trim());
    repoBtn.textContent = 'View Release Notes';
  }

  if (shaValEl && DOWNLOAD_CONFIG.sha256) {
    shaValEl.textContent = DOWNLOAD_CONFIG.sha256;
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const text = DOWNLOAD_CONFIG.sha256
        ? `${DOWNLOAD_CONFIG.checksumCommand}\n# Expected: ${DOWNLOAD_CONFIG.sha256}`
        : DOWNLOAD_CONFIG.checksumCommand;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => {
          copyBtn.textContent = 'Copied';
          setTimeout(() => { copyBtn.textContent = 'Copy command'; }, 1600);
        }).catch(() => {});
      }
    });
  }
})();

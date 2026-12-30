'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Tray, Menu, nativeImage, screen, globalShortcut, ipcMain, dialog, shell } = require('electron');
const { PublicPrimeEngine } = require('../src/core/engine');
const { warmupTtsWorker } = require('../src/desktop/tts-service');

const COMPACT_SIZE = { width: 152, height: 152 };
const EXPANDED_SIZE = { width: 436, height: 564 };
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const HTML_PATH = path.join(__dirname, '..', 'renderer', 'companion.html');
const EXPECTED_URL = pathToFileURL(HTML_PATH).href;
const ICON_PATH = path.join(__dirname, '..', 'assets', 'branding', 'prime-icon-32.png');

const ALLOWED_OPS = new Set([
  'app.status',
  'alpha.start',
  'alpha.stop',
  'alpha.setPackageDir',
  'alpha.download',
  'updates.status',
  'updates.check',
  'updates.setFeedUrl',
  'command.parse',
  'command.openApp',
  'chat.send',
  'notes.list',
  'notes.add',
  'notes.update',
  'notes.delete',
  'system.info',
  'system.setVolume',
  'system.setMuted',
  'system.mediaKey',
  'voice.listen',
  'voice.stop',
  'tts.speak',
  'settings.save'
]);

let win = null;
let tray = null;
let engine = null;
let cursorTimer = null;
let isExpanded = false;
let isQuitting = false;

function isTrustedSender(event) {
  if (!win || win.isDestroyed() || !event || !event.senderFrame) return false;
  return event.sender === win.webContents && event.senderFrame.url === EXPECTED_URL;
}

function positionBottomRight(size) {
  const wa = (screen.getPrimaryDisplay() && screen.getPrimaryDisplay().workArea) || { x: 0, y: 0, width: 1280, height: 720 };
  const x = Math.round(wa.x + wa.width - size.width - 20);
  const y = Math.round(wa.y + wa.height - size.height - 20);
  return { x, y };
}

function setExpanded(nextExpanded) {
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  const sz = nextExpanded ? EXPANDED_SIZE : COMPACT_SIZE;
  const wa = (screen.getPrimaryDisplay() && screen.getPrimaryDisplay().workArea) || { x: 0, y: 0, width: 1280, height: 720 };
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  const x = Math.max(wa.x + 6, Math.min(wa.x + wa.width - sz.width - 6, right - sz.width));
  const y = Math.max(wa.y + 6, Math.min(wa.y + wa.height - sz.height - 6, bottom - sz.height));
  isExpanded = Boolean(nextExpanded);
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: sz.width, height: sz.height });
}

function createWindow() {
  const pos = positionBottomRight(COMPACT_SIZE);
  win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: COMPACT_SIZE.width,
    height: COMPACT_SIZE.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    title: 'PRIME',
    icon: path.join(__dirname, '..', 'assets', 'branding', 'prime.ico'),
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (ev, url) => {
    if (url !== EXPECTED_URL) ev.preventDefault();
  });
  win.setAlwaysOnTop(true, 'floating');
  void win.loadFile(HTML_PATH);

  win.on('closed', () => { win = null; });
}

function createTray() {
  const img = nativeImage.createFromPath(ICON_PATH);
  tray = new Tray(img);
  tray.setToolTip('PRIME v1.0');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Talk to PRIME (Ctrl+Shift+Space)', click: () => { if (win) { win.show(); win.webContents.send('prime:openTab', { tab: 'ai', voice: false }); } } },
    { label: 'Voice Command (Ctrl+Shift+V)', click: () => { if (win) { win.show(); win.webContents.send('prime:openTab', { tab: 'ai', voice: true }); } } },
    { label: 'Notes', click: () => { if (win) { win.show(); win.webContents.send('prime:openTab', { tab: 'notes', voice: false }); } } },
    { type: 'separator' },
    { label: 'Quit PRIME', click: () => { isQuitting = true; app.quit(); } }
  ]));
}

function startCursorTracking() {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    try {
      const pt = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const cx = b.x + b.width - 74;
      const cy = b.y + b.height - 74;
      const dx = Math.max(-1, Math.min(1, (pt.x - cx) / 280));
      const dy = Math.max(-1, Math.min(1, (pt.y - cy) / 280));
      win.webContents.send('prime:cursor', { dx, dy });
    } catch { /* ignore */ }
  }, 60);
}

app.whenReady().then(() => {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  engine = new PublicPrimeEngine({
    openExternalFn: (url) => {
      if (url === 'ms-settings:') return shell.openExternal(url);
      return Promise.resolve();
    },
    onEvent: (event) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('prime:event', event);
      }
    }
  });
  warmupTtsWorker();

  ipcMain.handle('prime:request', async (event, payload) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized sender.' };
    const op = payload && typeof payload.op === 'string' ? payload.op : '';
    if (!ALLOWED_OPS.has(op)) return { ok: false, error: 'Operation not allowed.' };
    const args = payload && payload.args && typeof payload.args === 'object' ? payload.args : {};
    return engine.handle(op, args);
  });

  ipcMain.handle('prime:setExpanded', (event, expanded) => {
    if (!isTrustedSender(event)) return false;
    setExpanded(Boolean(expanded));
    return isExpanded;
  });

  ipcMain.handle('prime:pickFolder', async (event) => {
    if (!isTrustedSender(event)) return null;
    const out = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Select PRIME Alpha Package Folder' });
    return out.canceled || !out.filePaths.length ? null : out.filePaths[0];
  });

  ipcMain.handle('prime:openExternal', async (event, rawUrl) => {
    if (!isTrustedSender(event)) return { ok: false };
    try {
      const u = new URL(String(rawUrl || ''));
      if (u.protocol !== 'https:') return { ok: false };
      await shell.openExternal(u.href);
      return { ok: true };
    } catch { return { ok: false }; }
  });

  ipcMain.on('prime:moveBy', (event, { dx, dy }) => {
    if (!isTrustedSender(event) || !win || win.isDestroyed()) return;
    const b = win.getBounds();
    win.setPosition(Math.round(b.x + (Number(dx) || 0)), Math.round(b.y + (Number(dy) || 0)));
  });

  createWindow();
  createTray();
  startCursorTracking();

  try {
    globalShortcut.register('CommandOrControl+Shift+Space', () => {
      if (win && !win.isDestroyed()) { win.show(); win.webContents.send('prime:openTab', { tab: 'ai', voice: false }); }
    });
    globalShortcut.register('CommandOrControl+Shift+V', () => {
      if (win && !win.isDestroyed()) { win.show(); win.webContents.send('prime:openTab', { tab: 'ai', voice: true }); }
    });
  } catch { /* ignore hotkey conflict */ }
});

app.on('window-all-closed', () => {
  if (isQuitting) app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (cursorTimer) { clearInterval(cursorTimer); cursorTimer = null; }
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  if (engine) engine.close();
});

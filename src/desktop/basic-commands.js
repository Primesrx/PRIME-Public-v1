'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const APP_MAP = Object.freeze({
  notepad: () => [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe')],
  calculator: () => [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'calc.exe')],
  explorer: () => [path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')],
  paint: () => [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'mspaint.exe')],
  chrome: () => [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'Application', 'chrome.exe')
  ],
  edge: () => [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ]
});

function parseBasicCommand(rawText) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!text) return { type: 'empty' };
  const cleaned = text.replace(/^(?:hey\s+|ok\s+)?prime[,:\s]+/i, '').trim();
  if (!cleaned) return { type: 'wake' };

  if (/^(?:what(?:'s| is) the )?(?:time|clock)(?: now)?\??$/i.test(cleaned)) return { type: 'time' };
  if (/^(?:what(?:'s| is) (?:the |today'?s )?date|date)\??$/i.test(cleaned)) return { type: 'date' };
  if (/^(?:what(?:'s| is) (?:my )?battery|battery(?: level| status)?)\??$/i.test(cleaned)) return { type: 'battery' };
  if (/^(?:mute|sound off|mute (?:audio|volume))$/i.test(cleaned)) return { type: 'volume_mute', muted: true };
  if (/^(?:unmute|sound on|unmute (?:audio|volume))$/i.test(cleaned)) return { type: 'volume_mute', muted: false };
  const vol = cleaned.match(/^(?:set )?(?:volume|sound) (?:to )?(\d{1,3})\s*%?$/i);
  if (vol) return { type: 'volume_set', level: Math.max(0, Math.min(100, Number(vol[1]))) };
  if (/^(?:volume up|louder)$/i.test(cleaned)) return { type: 'volume_step', delta: 10 };
  if (/^(?:volume down|quieter)$/i.test(cleaned)) return { type: 'volume_step', delta: -10 };
  if (/^(?:play|pause|play pause|resume)$/i.test(cleaned)) return { type: 'media', action: 'play_pause' };
  if (/^(?:next|next song|next track|skip)$/i.test(cleaned)) return { type: 'media', action: 'next' };
  if (/^(?:previous|prev|previous track)$/i.test(cleaned)) return { type: 'media', action: 'prev' };

  const note = cleaned.match(/^(?:add (?:a )?note|take (?:a )?note|note)[:\s]+(.+)$/i);
  if (note && note[1].trim()) return { type: 'note_add', text: note[1].trim() };
  if (/^(?:show |open )?(?:my )?notes$/i.test(cleaned)) return { type: 'open_tab', tab: 'notes' };

  const open = cleaned.match(/^(?:open|launch|start)\s+(chrome|edge|notepad|calculator|calc|explorer|files|paint|settings)$/i);
  if (open) {
    const raw = open[1].toLowerCase();
    const map = { calc: 'calculator', files: 'explorer' };
    return { type: 'open_app', app: map[raw] || raw };
  }
  if (/^(?:close|hide)(?: prime)?$/i.test(cleaned)) return { type: 'collapse' };
  return { type: 'chat', prompt: cleaned };
}

function launchBasicApp(appId, { openExternalFn = null } = {}) {
  if (appId === 'settings' && typeof openExternalFn === 'function') {
    void openExternalFn('ms-settings:');
    return { ok: true, label: 'Settings' };
  }
  const finder = APP_MAP[appId];
  if (!finder) return { ok: false, error: `App "${appId}" is not available in Public v1.0.` };
  const exe = finder().find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!exe) return { ok: false, error: `${appId} is not installed on this PC.` };
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { ok: true, label: appId };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not launch app.' };
  }
}

module.exports = { parseBasicCommand, launchBasicApp };

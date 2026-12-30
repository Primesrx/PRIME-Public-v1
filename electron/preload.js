'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('primePublic', Object.freeze({
  request: (op, args = {}) => ipcRenderer.invoke('prime:request', { op, args }),
  setExpanded: (expanded) => ipcRenderer.invoke('prime:setExpanded', Boolean(expanded)),
  pickFolder: () => ipcRenderer.invoke('prime:pickFolder'),
  openExternal: (url) => ipcRenderer.invoke('prime:openExternal', String(url || '')),
  moveBy: (dx, dy) => ipcRenderer.send('prime:moveBy', { dx: Number(dx) || 0, dy: Number(dy) || 0 }),
  onCursor: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('prime:cursor', (_ev, pos) => cb(pos));
  },
  onOpenTab: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('prime:openTab', (_ev, payload) => cb(payload));
  },
  onEvent: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('prime:event', (_ev, event) => cb(event));
  }
}));

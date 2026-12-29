'use strict';

const { randomUUID } = require('node:crypto');
const { readJsonFile, writeJsonAtomic } = require('../core/config');

const MAX_NOTES = 200;
const MAX_NOTE_LENGTH = 2000;

/**
 * Atomic persistent quick-note store for PRIME v1.0.
 * Stored locally in %LOCALAPPDATA%\PRIME-v1\notes.json.
 */
class NotesStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  _load() {
    const data = readJsonFile(this.filePath, null);
    return data && Array.isArray(data.notes) ? data.notes : [];
  }

  _save(notes) {
    writeJsonAtomic(this.filePath, { version: 1, notes: notes.slice(0, MAX_NOTES) });
  }

  list() {
    const notes = this._load();
    return notes
      .slice()
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
  }

  add({ text, pinned = false } = {}) {
    const clean = typeof text === 'string' ? text.trim().slice(0, MAX_NOTE_LENGTH) : '';
    if (!clean) throw new TypeError('Note text is required.');
    const notes = this._load();
    const now = new Date().toISOString();
    const note = {
      id: randomUUID().slice(0, 12),
      text: clean,
      pinned: Boolean(pinned),
      done: false,
      createdAt: now,
      updatedAt: now
    };
    notes.unshift(note);
    this._save(notes);
    return note;
  }

  update(id, patch = {}) {
    const notes = this._load();
    const idx = notes.findIndex((n) => n.id === id);
    if (idx < 0) throw Object.assign(new Error('Note not found.'), { code: 'ENOT_FOUND' });
    const cur = { ...notes[idx] };
    if (typeof patch.text === 'string') {
      const clean = patch.text.trim().slice(0, MAX_NOTE_LENGTH);
      if (!clean) throw new TypeError('Note text cannot be empty.');
      cur.text = clean;
    }
    if (typeof patch.pinned === 'boolean') cur.pinned = patch.pinned;
    if (typeof patch.done === 'boolean') cur.done = patch.done;
    cur.updatedAt = new Date().toISOString();
    notes[idx] = cur;
    this._save(notes);
    return cur;
  }

  remove(id) {
    const notes = this._load();
    const next = notes.filter((n) => n.id !== id);
    if (next.length === notes.length) return { deleted: false };
    this._save(next);
    return { deleted: true };
  }
}

module.exports = { NotesStore };

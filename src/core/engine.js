'use strict';

const { createConfig, readJsonFile, writeJsonAtomic } = require('./config');
const { AlphaRuntime } = require('./alpha-runtime');
const { NotesStore } = require('../desktop/notes-store');
const { getBatteryStatus, getVolumeStatus, setVolume, setMuted, sendMediaKey } = require('../desktop/system-info');
const { synthesizeSpeechSmart, closeTtsWorker } = require('../desktop/tts-service');
const { OfflineVoiceRecognizer } = require('../desktop/voice-recognizer');
const { parseBasicCommand, launchBasicApp } = require('../desktop/basic-commands');

const SYSTEM_PROMPT = [
  'You are PRIME, a friendly, concise, helpful local AI desktop companion powered by PRIME Alpha.',
  'Reply naturally in English or Hinglish matching the user.',
  'Keep answers clear, honest, and easy to read aloud.'
].join(' ');

class PublicPrimeEngine {
  constructor({ dataDir, onEvent = () => {}, openExternalFn = null } = {}) {
    this.config = createConfig(dataDir ? { dataDir } : {});
    this.onEvent = onEvent;
    this.openExternalFn = openExternalFn;
    this.settings = {
      speakReplies: true,
      accentTheme: 'crimson',
      ...(readJsonFile(this.config.settingsFile, {}) || {})
    };
    this.notes = new NotesStore(this.config.notesFile);
    this.voice = new OfflineVoiceRecognizer();
    this.history = [];
    this.alpha = new AlphaRuntime({
      onState: (status) => this.onEvent({ name: 'alpha.state', ...status })
    });
  }

  async handle(op, args = {}) {
    switch (op) {
      case 'app.status':
        return {
          appName: this.config.appName,
          version: this.config.version,
          alpha: this.alpha.getStatus(),
          settings: { ...this.settings }
        };

      case 'alpha.start':
        return this.alpha.start();

      case 'alpha.stop':
        this.alpha.stop();
        return { ok: true, alpha: this.alpha.getStatus() };

      case 'command.parse':
        return parseBasicCommand(String(args.text || ''));

      case 'command.openApp':
        return launchBasicApp(String(args.app || ''), { openExternalFn: this.openExternalFn });

      case 'chat.send': {
        const prompt = String(args.text || '').trim();
        if (!prompt) throw new Error('Message text is required.');
        if (!this.alpha.getStatus().available) {
          return {
            ok: false,
            text: 'PRIME Alpha is stopped. Tap Ignition (Start Engine) to begin chatting!'
          };
        }
        const messages = [
          { role: 'system', content: SYSTEM_PROMPT },
          ...this.history.slice(-8),
          { role: 'user', content: prompt }
        ];
        const reqId = String(args.requestId || Date.now());
        const out = await this.alpha.generateStream(messages, {
          onToken: (token) => this.onEvent({ name: 'chat.token', requestId: reqId, token })
        });
        this.history.push({ role: 'user', content: prompt }, { role: 'assistant', content: out.text });
        if (this.history.length > 20) this.history = this.history.slice(-20);
        return { ok: true, text: out.text, model: 'PRIME Alpha' };
      }

      case 'notes.list':
        return { notes: this.notes.list() };

      case 'notes.add':
        return { note: this.notes.add({ text: args.text }) };

      case 'notes.update':
        return { note: this.notes.update(String(args.id || ''), { done: args.done, pinned: args.pinned }) };

      case 'notes.delete':
        return this.notes.remove(String(args.id || ''));

      case 'system.info': {
        const [battery, volume] = await Promise.all([getBatteryStatus(), getVolumeStatus()]);
        return { battery, volume };
      }

      case 'system.setVolume':
        return setVolume(args.level);

      case 'system.setMuted':
        return setMuted(Boolean(args.muted));

      case 'system.mediaKey':
        return sendMediaKey(String(args.action || 'play_pause'));

      case 'voice.listen':
        return this.voice.listenOnce({ timeoutSeconds: Number(args.timeoutSeconds) || 8 });

      case 'voice.stop':
        this.voice.stop();
        return { ok: true };

      case 'tts.speak':
        return synthesizeSpeechSmart(String(args.text || ''), {
          engine: 'auto',
          voice: 'en-IN-NeerjaExpressiveNeural'
        });

      case 'settings.save':
        if (typeof args.speakReplies === 'boolean') this.settings.speakReplies = args.speakReplies;
        if (['crimson', 'ice', 'emerald', 'violet', 'gold'].includes(args.accentTheme)) this.settings.accentTheme = args.accentTheme;
        writeJsonAtomic(this.config.settingsFile, this.settings);
        return { ...this.settings };

      default:
        throw new Error(`Unsupported operation: ${op}`);
    }
  }

  close() {
    try { this.voice.stop(); } catch { /* ignore */ }
    try { closeTtsWorker(); } catch { /* ignore */ }
    try { this.alpha.stop(); } catch { /* ignore */ }
  }
}

module.exports = { PublicPrimeEngine };

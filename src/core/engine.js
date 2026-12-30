'use strict';

const path = require('node:path');
const { createConfig, readJsonFile, writeJsonAtomic } = require('./config');
const { AlphaRuntime } = require('./alpha-runtime');
const { RemoteConfigService, DEFAULT_FEED_URL } = require('./remote-config');
const { NotesStore } = require('../desktop/notes-store');
const { getBatteryStatus, getVolumeStatus, setVolume, setMuted, sendMediaKey } = require('../desktop/system-info');
const { synthesizeSpeechSmart, closeTtsWorker } = require('../desktop/tts-service');
const { OfflineVoiceRecognizer } = require('../desktop/voice-recognizer');
const { parseBasicCommand, launchBasicApp } = require('../desktop/basic-commands');

const SYSTEM_PROMPT = [
  'You are PRIME, a friendly, concise, helpful local AI desktop companion powered by the PRIME Alpha Series.',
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
      accentTheme: 'monochrome',
      alphaPackageDir: '',
      updateFeedUrl: DEFAULT_FEED_URL,
      ...(readJsonFile(this.config.settingsFile, {}) || {})
    };
    this.notes = new NotesStore(this.config.notesFile);
    this.voice = new OfflineVoiceRecognizer();
    this.history = [];
    this.remote = new RemoteConfigService({
      cacheFile: path.join(this.config.dataDir, 'remote-manifest.json'),
      currentVersion: this.config.version,
      feedUrl: this.settings.updateFeedUrl || DEFAULT_FEED_URL
    });
    this.alpha = new AlphaRuntime({
      customDir: this.settings.alphaPackageDir || '',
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
          remote: this.remote.getState(),
          settings: { ...this.settings }
        };

      case 'alpha.start':
        return this.alpha.start();

      case 'alpha.stop':
        this.alpha.stop();
        return { ok: true, alpha: this.alpha.getStatus() };

      case 'alpha.setPackageDir': {
        const dir = String(args.dir || '').trim();
        this.settings.alphaPackageDir = dir;
        writeJsonAtomic(this.config.settingsFile, this.settings);
        const status = this.alpha.setCustomDir(dir);
        return { ok: true, alpha: status };
      }

      case 'alpha.download': {
        const id = String(args.id || '').trim().toLowerCase();
        const list = (this.remote.manifest && this.remote.manifest.alphaSeries) || [];
        const entry = list.find((m) => m.id === id);
        if (!entry) throw new Error('Selected PRIME Alpha tier was not found in the manifest.');
        const res = await this.alpha.downloadPackage(entry, (p) => {
          this.onEvent({ name: 'alpha.downloadProgress', id, ...p });
        });
        this.settings.alphaPackageDir = res.status.packageDir;
        writeJsonAtomic(this.config.settingsFile, this.settings);
        return res;
      }

      case 'updates.status':
        return this.remote.getState();

      case 'updates.check': {
        const state = await this.remote.refresh();
        this.onEvent({ name: 'remote.updated', ...state });
        return state;
      }

      case 'updates.setFeedUrl': {
        const nextUrl = this.remote.setFeedUrl(args.url);
        this.settings.updateFeedUrl = nextUrl;
        writeJsonAtomic(this.config.settingsFile, this.settings);
        const state = await this.remote.refresh();
        this.onEvent({ name: 'remote.updated', ...state });
        return state;
      }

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
            text: `${this.alpha.modelLabel} isn't running yet. Open the Alpha tab to Download or Locate your package, then tap Start Engine.`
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
        return { ok: true, text: out.text, model: out.model };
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
        if (['monochrome', 'crimson', 'ice', 'emerald', 'violet', 'gold'].includes(args.accentTheme)) this.settings.accentTheme = args.accentTheme;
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

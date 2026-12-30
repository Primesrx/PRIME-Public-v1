'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { URL, fileURLToPath } = require('node:url');
const { readJsonFile, writeJsonAtomic } = require('./config');

const DEFAULT_FEED_URL = 'https://primesrx.github.io/PRIME-Public-v1/updates/manifest.json';

function validateFeedUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol === 'https:') return u.href;
  if (u.protocol === 'file:') return u.href;
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.href;
  return null;
}

function defaultManifest() {
  return {
    schemaVersion: 1,
    version: '1.0.0',
    channel: 'stable',
    announcement: '',
    announcementKind: 'info',
    maintenanceMode: false,
    maintenanceMessage: '',
    installer: { url: '', sha256: '', sizeLabel: 'Windows x64 Installer' },
    releaseNotes: '',
    branding: {
      appTitle: 'PRIME',
      tagline: 'Local AI Desktop Companion · PRIME Alpha Series',
      defaultTheme: 'dark',
      accentColor: 'monochrome',
      welcomeMessage: "Hi! I'm PRIME powered by the PRIME Alpha Series. Ask anything, run quick shortcuts, or open the Alpha tab to set up your engine."
    },
    features: {
      floatingCompanion: true,
      speedometerIgnition: true,
      notes: true,
      quickCommands: true,
      voiceInput: true,
      voiceOutput: true,
      alphaHub: true,
      plugins: false,
      themeSelector: true
    },
    alphaSeries: [
      { id: 'alpha-1', name: 'PRIME Alpha-1', subtitle: 'Fast & Light', ramLabel: '4 GB RAM', sizeLabel: '~1.0 GB', status: 'available', recommended: true, description: 'Fast local assistant ideal for everyday chat and quick commands.', downloadUrl: '', sha256: '', engineUrl: '', engineSha256: '', fileName: 'prime-alpha-1.alpha' },
      { id: 'alpha-3', name: 'PRIME Alpha-3', subtitle: 'Balanced Everyday', ramLabel: '6 GB RAM', sizeLabel: '~2.0 GB', status: 'coming_soon', recommended: false, description: 'Smarter English & Hinglish conversations with crisp reasoning.', downloadUrl: '', sha256: '', engineUrl: '', engineSha256: '', fileName: 'prime-alpha-3.alpha' },
      { id: 'alpha-4', name: 'PRIME Alpha-4', subtitle: 'Smart Companion', ramLabel: '8 GB RAM', sizeLabel: '~2.6 GB', status: 'coming_soon', recommended: false, description: 'Enhanced context memory and stronger multi-step task planning.', downloadUrl: '', sha256: '', engineUrl: '', engineSha256: '', fileName: 'prime-alpha-4.alpha' },
      { id: 'alpha-5', name: 'PRIME Alpha-5', subtitle: 'Pro Reasoning', ramLabel: '10 GB RAM', sizeLabel: '~3.4 GB', status: 'locked', recommended: false, description: 'Deeper technical explanations and richer conversations.', downloadUrl: '', sha256: '', engineUrl: '', engineSha256: '', fileName: 'prime-alpha-5.alpha' },
      { id: 'alpha-7', name: 'PRIME Alpha-7', subtitle: 'Flagship Power', ramLabel: '12–16 GB RAM', sizeLabel: '~4.7 GB', status: 'locked', recommended: false, description: 'Flagship PRIME Alpha Series intelligence.', downloadUrl: '', sha256: '', engineUrl: '', engineSha256: '', fileName: 'prime-alpha-7.alpha' }
    ],
    plugins: [],
    notifications: []
  };
}

function fetchJson(rawUrl, timeoutMs = 8000, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 4) { reject(new Error('Too many redirects.')); return; }
    const u = new URL(rawUrl);
    if (u.protocol === 'file:') {
      try { resolve(JSON.parse(fs.readFileSync(fileURLToPath(u), 'utf8'))); } catch (err) { reject(err); }
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u.href, { headers: { 'User-Agent': 'PRIME-Public/1.0' }, timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = validateFeedUrl(new URL(res.headers.location, u).href);
        if (!nextUrl) { reject(new Error('Blocked unsafe redirect URL.')); return; }
        fetchJson(nextUrl, timeoutMs, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`Update feed returned HTTP ${res.statusCode}`));
        return;
      }
      let buf = '';
      res.on('data', (c) => {
        buf += String(c);
        if (buf.length > 512_000) { req.destroy(); reject(new Error('Manifest too large.')); }
      });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch { reject(new Error('Invalid update manifest JSON.')); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Update check timed out.')); });
    req.on('error', reject);
  });
}

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

class RemoteConfigService {
  constructor({ cacheFile, currentVersion = '1.0.0', feedUrl = DEFAULT_FEED_URL } = {}) {
    this.cacheFile = cacheFile;
    this.currentVersion = currentVersion;
    this.feedUrl = validateFeedUrl(feedUrl) || DEFAULT_FEED_URL;
    this.manifest = readJsonFile(this.cacheFile, null) || defaultManifest();
    this.lastCheckedAt = null;
    this.lastError = null;
  }

  setFeedUrl(raw) {
    const clean = String(raw || '').trim();
    if (!clean) { this.feedUrl = DEFAULT_FEED_URL; return this.feedUrl; }
    const valid = validateFeedUrl(clean);
    if (!valid) throw new Error('Feed URL must be https:// (or localhost/file:// for local testing).');
    this.feedUrl = valid;
    return this.feedUrl;
  }

  getState() {
    const latest = String((this.manifest && this.manifest.version) || this.currentVersion);
    return {
      feedUrl: this.feedUrl,
      currentVersion: this.currentVersion,
      latestVersion: latest,
      updateAvailable: compareSemver(latest, this.currentVersion) > 0,
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
      manifest: this.manifest
    };
  }

  async refresh({ fetchJsonFn = fetchJson } = {}) {
    try {
      const raw = await fetchJsonFn(this.feedUrl);
      if (!raw || typeof raw !== 'object' || typeof raw.version !== 'string') {
        throw new Error('Manifest is missing a valid version.');
      }
      const base = defaultManifest();
      this.manifest = {
        ...base,
        ...raw,
        branding: { ...base.branding, ...(raw.branding || {}) },
        features: { ...base.features, ...(raw.features || {}) },
        installer: { ...base.installer, ...(raw.installer || {}) },
        alphaSeries: Array.isArray(raw.alphaSeries) ? raw.alphaSeries : base.alphaSeries,
        plugins: Array.isArray(raw.plugins) ? raw.plugins : [],
        notifications: Array.isArray(raw.notifications) ? raw.notifications : []
      };
      this.lastCheckedAt = new Date().toISOString();
      this.lastError = null;
      if (this.cacheFile) {
        fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
        writeJsonAtomic(this.cacheFile, this.manifest);
      }
      return { ok: true, ...this.getState() };
    } catch (err) {
      this.lastCheckedAt = new Date().toISOString();
      this.lastError = (err && err.message) || 'Could not reach update feed.';
      return { ok: false, error: this.lastError, ...this.getState() };
    }
  }
}

module.exports = { RemoteConfigService, DEFAULT_FEED_URL, validateFeedUrl, defaultManifest };

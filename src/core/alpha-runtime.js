'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { URL } = require('node:url');

function getDefaultAlphaDir() {
  const base = process.env.LOCALAPPDATA || process.cwd();
  return path.join(base, 'PRIME-Alpha');
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

function formatAlphaTierLabel(fileName) {
  const low = String(fileName || '').toLowerCase();
  if (/alpha[-_]?7|7b/i.test(low)) return 'PRIME Alpha-7';
  if (/alpha[-_]?5|5b/i.test(low)) return 'PRIME Alpha-5';
  if (/alpha[-_]?4|4b/i.test(low)) return 'PRIME Alpha-4';
  if (/alpha[-_]?3|3b/i.test(low)) return 'PRIME Alpha-3';
  if (/alpha[-_]?1|1\.5b/i.test(low)) return 'PRIME Alpha-1';
  return 'PRIME Alpha';
}

function downloadWithVerify(rawUrl, destPath, expectedSha256, onProgress = () => {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error('Too many redirects.')); return; }
    let u;
    try { u = new URL(rawUrl); } catch { reject(new Error('Invalid download URL.')); return; }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))) {
      reject(new Error('Only HTTPS downloads are permitted.'));
      return;
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.part`;
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u.href, { headers: { 'User-Agent': 'PRIME-Public/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadWithVerify(new URL(res.headers.location, u).href, destPath, expectedSha256, onProgress, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`Download failed (HTTP ${res.statusCode}).`));
        return;
      }
      const total = Number(res.headers['content-length']) || 0;
      let received = 0;
      const out = fs.createWriteStream(tmp);
      res.on('data', (chunk) => {
        received += chunk.length;
        const percent = total ? Math.min(100, Math.round((received / total) * 100)) : null;
        onProgress({ percent, receivedBytes: received, totalBytes: total });
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(async () => {
          try {
            const actual = await sha256File(tmp);
            if (expectedSha256 && actual.toLowerCase() !== expectedSha256.toLowerCase()) {
              try { fs.unlinkSync(tmp); } catch {}
              reject(new Error('Integrity check failed — file discarded.'));
              return;
            }
            fs.renameSync(tmp, destPath);
            resolve({ path: destPath, sha256: actual, sizeBytes: received });
          } catch (err) {
            try { fs.unlinkSync(tmp); } catch {}
            reject(err);
          }
        });
      });
      out.on('error', (err) => { try { fs.unlinkSync(tmp); } catch {} reject(err); });
    });
    req.on('error', (err) => { try { fs.unlinkSync(tmp); } catch {} reject(err); });
  });
}

function findEngineAndModelInRoot(root) {
  if (!root || !fs.existsSync(root)) return null;
  const binCandidates = [
    path.join(root, 'engine', 'prime-alpha-engine.exe'),
    path.join(root, 'prime-alpha-engine.exe')
  ];
  // Also recognize standard standalone engine binary placed in the selected folder
  for (const sub of [path.join(root, 'engine'), root]) {
    if (!fs.existsSync(sub)) continue;
    try {
      const files = fs.readdirSync(sub);
      for (const f of files) {
        if (/^prime-alpha.*\.exe$/i.test(f)) {
          binCandidates.push(path.join(sub, f));
        }
      }
    } catch { /* ignore */ }
  }
  const binaryPath = binCandidates.find((p) => fs.existsSync(p));
  if (!binaryPath) return null;

  const modelDirs = [path.join(root, 'models'), root];
  let modelPath = '';
  for (const md of modelDirs) {
    if (!fs.existsSync(md)) continue;
    try {
      const weight = fs.readdirSync(md).find((f) => /\.alpha$/i.test(f));
      if (weight) { modelPath = path.join(md, weight); break; }
    } catch { /* ignore */ }
  }
  if (!modelPath) return null;
  return {
    root,
    binaryPath,
    modelPath,
    modelLabel: formatAlphaTierLabel(path.basename(modelPath))
  };
}

/**
 * PRIME Alpha Series Local Runtime Manager.
 * Runs strictly on loopback (127.0.0.1) — zero cloud AI dependencies.
 * All user-facing status labels strictly report "PRIME Alpha Series".
 */
class AlphaRuntime {
  constructor({ port = 8089, customDir = '', onState = () => {} } = {}) {
    this.port = Number(port) || 8089;
    this.customDir = String(customDir || '');
    this.onState = typeof onState === 'function' ? onState : () => {};
    this.proc = null;
    this.state = 'stopped';
    this.modelLabel = 'PRIME Alpha';
    this.error = null;
    this.binaryPath = '';
    this.modelPath = '';
    this.packageRoot = '';
    this.downloading = false;
    this._discoverBundled();
  }

  setCustomDir(dirPath) {
    this.customDir = String(dirPath || '').trim();
    this._discoverBundled();
    try { this.onState(this.getStatus()); } catch { /* ignore */ }
    return this.getStatus();
  }

  _discoverBundled() {
    this.binaryPath = '';
    this.modelPath = '';
    this.packageRoot = '';
    const roots = [];
    if (this.customDir) roots.push(this.customDir);
    if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'local-ai'));
    roots.push(path.join(process.cwd(), 'local-ai'));
    roots.push(getDefaultAlphaDir());
    for (const root of roots) {
      const found = findEngineAndModelInRoot(root);
      if (found) {
        this.packageRoot = found.root;
        this.binaryPath = found.binaryPath;
        this.modelPath = found.modelPath;
        this.modelLabel = found.modelLabel;
        break;
      }
    }
  }

  getStatus() {
    return {
      state: this.state,
      available: this.state === 'ready',
      modelLabel: this.modelLabel,
      packageDir: this.packageRoot || this.customDir || getDefaultAlphaDir(),
      configured: Boolean(this.binaryPath && this.modelPath && fs.existsSync(this.binaryPath) && fs.existsSync(this.modelPath)),
      downloading: this.downloading,
      error: this.error
    };
  }

  _setState(next, err = null) {
    this.state = next;
    this.error = err;
    try { this.onState(this.getStatus()); } catch { /* ignore */ }
  }

  _healthCheck() {
    return new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${this.port}/health`, { timeout: 1500 }, (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 300);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
  }

  async downloadPackage(entry, onProgress = () => {}) {
    if (this.downloading) throw new Error('A PRIME Alpha download is already running.');
    if (!entry || !entry.downloadUrl) {
      throw new Error('No download link has been published for this tier yet. Use Locate Folder if you already have it on your PC.');
    }
    if (!entry.sha256 || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
      throw new Error('This package is missing a verified SHA-256 checksum and cannot be downloaded yet.');
    }
    this.downloading = true;
    const baseDir = getDefaultAlphaDir();
    try {
      if (entry.engineUrl && entry.engineSha256 && /^[a-f0-9]{64}$/i.test(entry.engineSha256)) {
        const engDest = path.join(baseDir, 'engine', 'prime-alpha-engine.exe');
        if (!fs.existsSync(engDest)) {
          onProgress({ phase: 'engine', percent: 0, message: 'Downloading PRIME Alpha Engine…' });
          await downloadWithVerify(entry.engineUrl, engDest, entry.engineSha256, (p) => {
            onProgress({ phase: 'engine', ...p, message: `Downloading PRIME Alpha Engine${p.percent !== null ? ` (${p.percent}%)` : ''}…` });
          });
        }
      }
      const safeName = path.basename(String(entry.fileName || `${entry.id || 'prime-alpha'}.alpha`));
      const modelDest = path.join(baseDir, 'models', safeName);
      onProgress({ phase: 'model', percent: 0, message: `Downloading ${entry.name || 'PRIME Alpha'}…` });
      await downloadWithVerify(entry.downloadUrl, modelDest, entry.sha256, (p) => {
        onProgress({ phase: 'model', ...p, message: `Downloading ${entry.name || 'PRIME Alpha'}${p.percent !== null ? ` (${p.percent}%)` : ''}…` });
      });
      this.customDir = baseDir;
      this._discoverBundled();
      onProgress({ phase: 'done', percent: 100, message: `${entry.name || 'PRIME Alpha'} installed & verified!` });
      return { ok: true, status: this.getStatus() };
    } finally {
      this.downloading = false;
      try { this.onState(this.getStatus()); } catch { /* ignore */ }
    }
  }

  async start() {
    if (this.state === 'ready') return { started: true, status: this.getStatus() };
    this._discoverBundled();
    if (!this.binaryPath || !this.modelPath) {
      this._setState('stopped', 'PRIME Alpha package not installed yet.');
      return {
        started: false,
        needsPackage: true,
        reason: 'PRIME Alpha isn\'t installed yet — open the Alpha tab to Download or Locate Folder.',
        status: this.getStatus()
      };
    }
    this._setState('loading');
    const args = ['-m', this.modelPath, '--host', '127.0.0.1', '--port', String(this.port), '-c', '4096', '--threads', '4', '--no-webui'];
    try {
      this.proc = spawn(this.binaryPath, args, { stdio: 'ignore', windowsHide: true });
      this.proc.on('exit', () => {
        this.proc = null;
        if (this.state !== 'stopped') this._setState('stopped');
      });
    } catch (err) {
      this._setState('error', 'Failed to launch PRIME Alpha.');
      return { started: false, reason: (err && err.message) || 'Launch error.', status: this.getStatus() };
    }

    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (!this.proc) {
        this._setState('error', 'PRIME Alpha stopped during startup.');
        return { started: false, reason: 'PRIME Alpha exited during startup.', status: this.getStatus() };
      }
      if (await this._healthCheck()) {
        this._setState('ready');
        return { started: true, status: this.getStatus() };
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    this.stop();
    return { started: false, reason: 'PRIME Alpha startup timed out.', status: this.getStatus() };
  }

  generateStream(messages, { onToken = () => {}, maxTokens = 512, temperature = 0.55 } = {}) {
    return new Promise((resolve, reject) => {
      if (this.state !== 'ready') {
        reject(new Error('PRIME Alpha is not running yet. Tap Start Engine first.'));
        return;
      }
      const payload = JSON.stringify({
        model: 'prime-alpha',
        messages,
        stream: true,
        max_tokens: maxTokens,
        temperature
      });
      const req = http.request({
        host: '127.0.0.1',
        port: this.port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout: 60_000
      }, (res) => {
        let buf = '';
        let fullText = '';
        res.on('data', (chunk) => {
          buf += String(chunk);
          let nl;
          while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (raw === '[DONE]') continue;
            try {
              const obj = JSON.parse(raw);
              const tok = obj.choices && obj.choices[0] && obj.choices[0].delta && obj.choices[0].delta.content;
              if (tok) {
                fullText += tok;
                onToken(tok);
              }
            } catch { /* ignore partial chunk */ }
          }
        });
        res.on('end', () => resolve({ text: fullText.trim() || 'Done.', model: this.modelLabel }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(new Error('PRIME Alpha timed out.')); });
      req.write(payload);
      req.end();
    });
  }

  stop() {
    const p = this.proc;
    this.proc = null;
    if (p) {
      try { p.kill(); } catch { /* ignore */ }
    }
    this._setState('stopped');
  }
}

module.exports = { AlphaRuntime, getDefaultAlphaDir };

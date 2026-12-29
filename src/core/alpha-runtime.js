'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

/**
 * PRIME Alpha Local Runtime Manager.
 * Runs strictly on loopback (127.0.0.1) — zero cloud AI dependencies.
 * All user-facing status labels report "PRIME Alpha".
 */
class AlphaRuntime {
  constructor({ port = 8089, onState = () => {} } = {}) {
    this.port = Number(port) || 8089;
    this.onState = typeof onState === 'function' ? onState : () => {};
    this.proc = null;
    this.state = 'stopped';
    this.modelLabel = 'PRIME Alpha';
    this.error = null;
    this.binaryPath = '';
    this.modelPath = '';
    this._discoverBundled();
  }

  _discoverBundled() {
    const roots = [];
    if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'local-ai'));
    roots.push(path.join(process.cwd(), 'local-ai'));
    for (const root of roots) {
      const binDir = path.join(root, 'engine');
      const binCandidate = path.join(binDir, 'prime-alpha-engine.exe');
      const modelDir = path.join(root, 'models');
      if (!fs.existsSync(binCandidate) || !fs.existsSync(modelDir)) continue;
      const weight = fs.readdirSync(modelDir).find((f) => /\.(?:gguf|alpha)$/i.test(f));
      if (!weight) continue;
      this.binaryPath = binCandidate;
      this.modelPath = path.join(modelDir, weight);
      break;
    }
  }

  getStatus() {
    return {
      state: this.state,
      available: this.state === 'ready',
      modelLabel: this.modelLabel,
      configured: Boolean(this.binaryPath && this.modelPath && fs.existsSync(this.binaryPath) && fs.existsSync(this.modelPath)),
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

  async start() {
    if (this.state === 'ready') return { started: true, status: this.getStatus() };
    this._discoverBundled();
    if (!this.binaryPath || !this.modelPath) {
      this._setState('stopped', 'PRIME Alpha local package not found.');
      return { started: false, reason: 'PRIME Alpha engine files are not installed yet.', status: this.getStatus() };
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
        res.on('end', () => resolve({ text: fullText.trim() || 'Done.', model: 'PRIME Alpha' }));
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

module.exports = { AlphaRuntime };

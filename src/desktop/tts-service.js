'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { stripEmojisAndMarkdown, synthesizeNaturalSpeech } = require('./system-info');

const EDGE_NEURAL_VOICES = Object.freeze([
  { id: 'en-IN-NeerjaExpressiveNeural', label: 'Neerja Expressive (Indian English / Hinglish · Female)', lang: 'en-IN' },
  { id: 'en-IN-NeerjaNeural', label: 'Neerja (Indian English / Hinglish · Female)', lang: 'en-IN' },
  { id: 'hi-IN-SwaraNeural', label: 'Swara (Hindi / Hinglish · Female)', lang: 'hi-IN' },
  { id: 'en-US-AriaNeural', label: 'Aria (US English · Expressive Female)', lang: 'en-US' },
  { id: 'en-US-JennyNeural', label: 'Jenny (US English · Warm Female)', lang: 'en-US' }
]);

// Embedded persistent Python worker so edge_tts imports ONCE and stays warm in memory
// (works identically from source and inside packaged Electron app.asar — zero temp files!).
const WARM_WORKER_SCRIPT = [
  'import sys, json, asyncio, base64, edge_tts',
  'async def handle(req):',
  '    rid = req.get("id")',
  '    text = req.get("text", "")',
  '    voice = req.get("voice", "en-IN-NeerjaExpressiveNeural")',
  '    try:',
  '        comm = edge_tts.Communicate(text, voice)',
  '        buf = bytearray()',
  '        async for ch in comm.stream():',
  '            if ch["type"] == "audio":',
  '                buf.extend(ch["data"])',
  '        if len(buf) < 128:',
  '            return {"id": rid, "ok": False, "error": "empty audio"}',
  '        return {"id": rid, "ok": True, "voice": voice, "b64": base64.b64encode(bytes(buf)).decode("ascii")}',
  '    except Exception as e:',
  '        return {"id": rid, "ok": False, "error": str(e)}',
  'async def main():',
  '    print(json.dumps({"ready": True}), flush=True)',
  '    loop = asyncio.get_running_loop()',
  '    while True:',
  '        line = await loop.run_in_executor(None, sys.stdin.readline)',
  '        if not line:',
  '            break',
  '        line = line.strip()',
  '        if not line:',
  '            continue',
  '        try:',
  '            req = json.loads(line)',
  '        except Exception:',
  '            continue',
  '        res = await handle(req)',
  '        print(json.dumps(res), flush=True)',
  'asyncio.run(main())'
].join('\n');

function hasDevanagari(text) {
  return /[\u0900-\u097F]/.test(String(text || ''));
}

function execFileAsync(exe, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: opts.timeoutMs || 20_000, maxBuffer: opts.maxBuffer || 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? (String(stderr || err.message || 'Process failed').trim()) : null
      });
    });
  });
}

let cachedEdgeProbe = null;

async function detectEdgeTts({ runFn = execFileAsync, forceRefresh = false } = {}) {
  if (!forceRefresh && runFn === execFileAsync && cachedEdgeProbe !== null) {
    return cachedEdgeProbe;
  }
  const py = await runFn('python', ['-c', 'import edge_tts; print("OK")'], { timeoutMs: 6000 });
  if (py.ok && py.stdout.includes('OK')) {
    const out = { available: true, mode: 'python' };
    if (runFn === execFileAsync) cachedEdgeProbe = out;
    return out;
  }
  const bin = await runFn('edge-tts', ['--version'], { timeoutMs: 5000 });
  if (bin.ok) {
    const out = { available: true, mode: 'cli' };
    if (runFn === execFileAsync) cachedEdgeProbe = out;
    return out;
  }
  const miss = { available: false, mode: null };
  if (runFn === execFileAsync) cachedEdgeProbe = miss;
  return miss;
}

class WarmEdgeTtsWorker {
  constructor() {
    this.proc = null;
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.ready = false;
    this.starting = null;
    this.dead = false;
  }

  _cleanup(errMsg = 'TTS worker closed') {
    this.ready = false;
    this.starting = null;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: errMsg });
    }
    this.pending.clear();
    this.proc = null;
    this.buf = '';
  }

  ensureStarted() {
    if (this.dead) return Promise.resolve(false);
    if (this.proc && this.ready) return Promise.resolve(true);
    if (this.starting) return this.starting;

    this.starting = new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      let child;
      try {
        child = spawn('python', ['-u', '-c', WARM_WORKER_SCRIPT], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        });
      } catch {
        this.dead = true;
        this.starting = null;
        finish(false);
        return;
      }
      this.proc = child;
      const bootTimer = setTimeout(() => {
        if (!this.ready) {
          try { child.kill(); } catch { /* ignore */ }
          this._cleanup('TTS worker startup timeout');
          finish(false);
        }
      }, 8000);

      child.stdout.on('data', (chunk) => {
        this.buf += String(chunk);
        let nl;
        while ((nl = this.buf.indexOf('\n')) !== -1) {
          const line = this.buf.slice(0, nl).trim();
          this.buf = this.buf.slice(nl + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.ready) {
            clearTimeout(bootTimer);
            this.ready = true;
            this.starting = null;
            finish(true);
            continue;
          }
          if (msg.id && this.pending.has(msg.id)) {
            const entry = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        }
      });

      child.on('error', () => {
        clearTimeout(bootTimer);
        this.dead = true;
        this._cleanup('python unavailable for warm edge-tts worker');
        finish(false);
      });

      child.on('exit', () => {
        clearTimeout(bootTimer);
        this._cleanup('TTS worker exited');
        finish(false);
      });
    });

    return this.starting;
  }

  async synthesize(text, voice, timeoutMs = 18_000) {
    const ok = await this.ensureStarted();
    if (!ok || !this.proc || !this.proc.stdin.writable) {
      return { ok: false, error: 'Warm edge-tts worker unavailable.' };
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: 'edge-tts synthesis timed out.' });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        this.proc.stdin.write(JSON.stringify({ id, text, voice }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: err && err.message ? err.message : 'Write failed' });
      }
    });
  }

  close() {
    if (this.proc) {
      try { this.proc.stdin.end(); } catch { /* ignore */ }
      try { this.proc.kill(); } catch { /* ignore */ }
    }
    this._cleanup('TTS worker shut down');
  }
}

const sharedWorker = new WarmEdgeTtsWorker();

function warmupTtsWorker() {
  if (process.platform === 'win32') {
    void sharedWorker.ensureStarted();
  }
}

function closeTtsWorker() {
  sharedWorker.close();
}

function detectPiper(piperExe = '', piperModel = '') {
  const exe = String(piperExe || '').trim();
  const model = String(piperModel || '').trim();
  return {
    available: Boolean(exe && model && fs.existsSync(exe) && fs.existsSync(model)),
    exe: exe || null,
    model: model || null
  };
}

async function synthesizeWithEdgeTts(text, { voice = 'en-IN-NeerjaExpressiveNeural', mode = 'python', runFn = execFileAsync, useWarmWorker = true } = {}) {
  const clean = stripEmojisAndMarkdown(text).slice(0, 1400);
  if (!clean) return { ok: false, error: 'Empty speech text.' };
  const pickedVoice = hasDevanagari(clean) ? 'hi-IN-SwaraNeural' : (EDGE_NEURAL_VOICES.some((v) => v.id === voice) ? voice : 'en-IN-NeerjaExpressiveNeural');

  // Fast path: persistent warm Python worker (no cold start, no disk temp file!)
  if (useWarmWorker && runFn === execFileAsync && mode === 'python') {
    const wr = await sharedWorker.synthesize(clean, pickedVoice);
    if (wr && wr.ok && wr.b64 && wr.b64.length > 128) {
      return {
        ok: true,
        engine: 'edge-tts',
        voice: wr.voice || pickedVoice,
        offline: false,
        warm: true,
        dataUrl: `data:audio/mpeg;base64,${wr.b64}`
      };
    }
  }

  const tmpMp3 = path.join(os.tmpdir(), `prime-tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp3`);
  try {
    const args = mode === 'cli'
      ? ['--voice', pickedVoice, '--text', clean, '--write-media', tmpMp3]
      : ['-m', 'edge_tts', '--voice', pickedVoice, '--text', clean, '--write-media', tmpMp3];
    const exe = mode === 'cli' ? 'edge-tts' : 'python';
    const res = await runFn(exe, args, { timeoutMs: 25_000 });
    if (!res.ok || !fs.existsSync(tmpMp3)) {
      return { ok: false, error: res.error || 'edge-tts failed to generate audio.' };
    }
    const bytes = fs.readFileSync(tmpMp3);
    if (bytes.length < 128) return { ok: false, error: 'edge-tts returned empty audio.' };
    return {
      ok: true,
      engine: 'edge-tts',
      voice: pickedVoice,
      offline: false,
      warm: false,
      dataUrl: `data:audio/mpeg;base64,${bytes.toString('base64')}`
    };
  } finally {
    try { fs.unlinkSync(tmpMp3); } catch { /* ignore */ }
  }
}

async function synthesizeWithPiper(text, { piperExe, piperModel, runFn = execFileAsync } = {}) {
  const clean = stripEmojisAndMarkdown(text).slice(0, 1400);
  if (!clean) return { ok: false, error: 'Empty speech text.' };
  if (!piperExe || !piperModel || !fs.existsSync(piperExe) || !fs.existsSync(piperModel)) {
    return { ok: false, error: 'Piper executable or ONNX voice model not configured.' };
  }
  const tmpTxt = path.join(os.tmpdir(), `prime-piper-${Date.now()}.txt`);
  const tmpWav = path.join(os.tmpdir(), `prime-piper-${Date.now()}.wav`);
  try {
    fs.writeFileSync(tmpTxt, clean, 'utf8');
    const b64In = Buffer.from(tmpTxt, 'utf8').toString('base64');
    const b64Exe = Buffer.from(piperExe, 'utf8').toString('base64');
    const b64Mod = Buffer.from(piperModel, 'utf8').toString('base64');
    const b64Out = Buffer.from(tmpWav, 'utf8').toString('base64');
    const script = `$ErrorActionPreference='Stop'; $in=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64In}')); $exe=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Exe}')); $mod=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Mod}')); $out=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Out}')); Get-Content -Raw -Encoding UTF8 -LiteralPath $in | & $exe --model $mod --output_file $out`;
    const res = await runFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 25_000 });
    if (!res.ok || !fs.existsSync(tmpWav)) return { ok: false, error: res.error || 'Piper synthesis failed.' };
    const bytes = fs.readFileSync(tmpWav);
    if (bytes.length < 128) return { ok: false, error: 'Piper returned empty audio.' };
    return {
      ok: true,
      engine: 'piper',
      voice: path.basename(piperModel, '.onnx'),
      offline: true,
      dataUrl: `data:audio/wav;base64,${bytes.toString('base64')}`
    };
  } finally {
    try { fs.unlinkSync(tmpTxt); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpWav); } catch { /* ignore */ }
  }
}

async function synthesizeSpeechSmart(text, opts = {}) {
  const pref = String(opts.engine || 'auto').toLowerCase();
  const runFn = opts.runFn || execFileAsync;
  const onecoreFn = opts.onecoreFn || synthesizeNaturalSpeech;

  if (pref === 'piper') {
    const p = detectPiper(opts.piperExe, opts.piperModel);
    if (p.available) {
      const r = await synthesizeWithPiper(text, { piperExe: p.exe, piperModel: p.model, runFn });
      if (r.ok) return r;
    }
  }

  if (pref === 'edge-tts' || pref === 'auto') {
    // Try warm worker directly first when using default executor (zero probe overhead!)
    if (runFn === execFileAsync) {
      const r = await synthesizeWithEdgeTts(text, {
        voice: opts.voice || 'en-IN-NeerjaExpressiveNeural',
        mode: 'python',
        runFn,
        useWarmWorker: true
      });
      if (r.ok) return r;
    } else {
      const edge = await detectEdgeTts({ runFn });
      if (edge.available) {
        const r = await synthesizeWithEdgeTts(text, { voice: opts.voice || 'en-IN-NeerjaExpressiveNeural', mode: edge.mode, runFn, useWarmWorker: false });
        if (r.ok) return r;
      }
    }
  }

  if (pref === 'auto') {
    const p = detectPiper(opts.piperExe, opts.piperModel);
    if (p.available) {
      const r = await synthesizeWithPiper(text, { piperExe: p.exe, piperModel: p.model, runFn });
      if (r.ok) return r;
    }
  }

  const fallback = await onecoreFn(text);
  return fallback.ok ? { ...fallback, engine: 'onecore', offline: true } : fallback;
}

module.exports = {
  EDGE_NEURAL_VOICES,
  detectEdgeTts,
  detectPiper,
  warmupTtsWorker,
  closeTtsWorker,
  synthesizeWithEdgeTts,
  synthesizeWithPiper,
  synthesizeSpeechSmart
};

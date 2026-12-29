'use strict';

const { spawn } = require('node:child_process');

/**
 * Offline Windows Speech Recognition using built-in System.Speech.Recognition.
 * Uses a HIGH-PRIORITY command grammar scoped strictly to PRIME v1.0 actions
 * ("open chrome", "battery level", "what time is it", "mute", etc.)
 * alongside free DictationGrammar for natural questions.
 */
class OfflineVoiceRecognizer {
  constructor() {
    this._child = null;
    this._listening = false;
  }

  get listening() {
    return this._listening;
  }

  stop() {
    this._listening = false;
    if (this._child) {
      try { this._child.kill(); } catch { /* ignore */ }
      this._child = null;
    }
    return { ok: true, listening: false };
  }

  listenOnce({ timeoutSeconds = 8 } = {}) {
    if (process.platform !== 'win32') {
      return Promise.resolve({ ok: false, error: 'Offline Windows speech recognition is only available on Windows.' });
    }
    this.stop();
    const safeSec = Math.max(3, Math.min(20, Math.round(Number(timeoutSeconds) || 8)));

    const ps = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if (-not $installed -or $installed.Count -eq 0) {
    Write-Output 'ERR:NO_RECOGNIZER|No Windows speech recognizer is installed. Enable Speech in Windows Settings.'
    exit 0
  }
  $culture = $installed[0].Culture
  $eng = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)

  # Compositional HIGH-PRIORITY command grammar scoped to Public v1.0 actions
  $phrases = New-Object System.Speech.Recognition.Choices
  $phrases.Add([string[]]@(
    'open chrome',
    'open edge',
    'open notepad',
    'open calculator',
    'open explorer',
    'open files',
    'open paint',
    'open settings',
    'open my notes',
    'show my notes',
    'notes',
    'what time is it',
    'time',
    'what is the date',
    'date',
    'battery level',
    'battery',
    'mute',
    'unmute',
    'volume up',
    'volume down',
    'louder',
    'quieter',
    'play',
    'pause',
    'resume',
    'next song',
    'next track',
    'previous song',
    'previous track',
    'close prime',
    'hide prime',
    'stop',
    'cancel'
  ))

  # Optional wake prefix
  $wake = New-Object System.Speech.Recognition.Choices
  $wake.Add([string[]]@('prime', 'hey prime', 'ok prime'))

  $gbBare = New-Object System.Speech.Recognition.GrammarBuilder($phrases)
  $gbBare.Culture = $culture
  $gBare = New-Object System.Speech.Recognition.Grammar($gbBare)
  $gBare.Name = 'PrimeCmd'
  $gBare.Weight = 1.0
  $gBare.Priority = 5

  $gbWake = New-Object System.Speech.Recognition.GrammarBuilder
  $gbWake.Culture = $culture
  $gbWake.Append($wake)
  $gbWake.Append($phrases)
  $gWake = New-Object System.Speech.Recognition.Grammar($gbWake)
  $gWake.Name = 'PrimeWakeCmd'
  $gWake.Weight = 1.0
  $gWake.Priority = 6

  # Lower-priority free dictation fallback so custom questions still work cleanly
  $gDict = New-Object System.Speech.Recognition.DictationGrammar
  $gDict.Name = 'Dictation'
  $gDict.Weight = 0.28
  $gDict.Priority = 0

  $eng.LoadGrammar($gWake)
  $eng.LoadGrammar($gBare)
  $eng.LoadGrammar($gDict)

  try {
    $eng.SetInputToDefaultAudioDevice()
  } catch {
    Write-Output 'ERR:NO_MIC|No microphone audio input device detected or mic access is disabled.'
    exit 0
  }
  $eng.InitialSilenceTimeout = [TimeSpan]::FromSeconds(${safeSec})
  $eng.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(1200)
  $eng.BabbleTimeout = [TimeSpan]::FromSeconds(${safeSec})
  $result = $eng.Recognize([TimeSpan]::FromSeconds(${safeSec + 3}))
  $eng.Dispose()
  if ($null -eq $result -or [string]::IsNullOrWhiteSpace($result.Text)) {
    Write-Output 'ERR:NO_SPEECH|No speech detected. Speak clearly closer to your mic and try again.'
    exit 0
  }
  $conf = [math]::Round($result.Confidence, 2)
  $gname = if ($result.Grammar) { $result.Grammar.Name } else { 'unknown' }
  $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($result.Text))
  Write-Output "OK:$conf|$gname|$b64"
} catch {
  $msg = $_.Exception.Message -replace '[\\r\\n]+', ' '
  Write-Output "ERR:SPEECH_FAIL|$msg"
}
`;

    return new Promise((resolve) => {
      this._listening = true;
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        this._listening = false;
        this._child = null;
        resolve(payload);
      };

      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      this._child = child;
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        finish({ ok: false, code: 'TIMEOUT', error: 'Listening timed out. Try again or type below.' });
      }, (safeSec + 8) * 1000);

      child.stdout.on('data', (chunk) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      child.on('error', (err) => {
        clearTimeout(timer);
        finish({ ok: false, code: 'SPAWN_ERR', error: err.message || 'Could not start Windows Speech Recognition.' });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const line = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '';
        if (line.startsWith('OK:')) {
          const parts = line.slice(3).split('|');
          const confidence = parts.length >= 3 ? Number(parts[0]) : (parts.length === 2 ? Number(parts[0]) : null);
          const grammar = parts.length >= 3 ? parts[1] : 'unknown';
          const b64 = parts.length >= 3 ? parts[2] : (parts[1] || '');
          try {
            const text = Buffer.from(b64, 'base64').toString('utf8').trim();
            if (text) {
              // Reject low-confidence dictation gibberish (e.g., "abdhabdauja") cleanly instead of executing junk!
              if (grammar === 'Dictation' && typeof confidence === 'number' && confidence > 0 && confidence < 0.56) {
                finish({
                  ok: false,
                  code: 'LOW_CONFIDENCE',
                  heard: text,
                  confidence,
                  error: `Heard "${text}" (${Math.round(confidence * 100)}% unsure) — tap mic and speak closer, or type below.`
                });
                return;
              }
              finish({ ok: true, text, confidence, grammar, engine: 'windows-system-speech' });
              return;
            }
          } catch { /* fall through */ }
        }
        if (line.startsWith('ERR:')) {
          const rest = line.slice(4);
          const sep = rest.indexOf('|');
          finish({
            ok: false,
            code: sep > 0 ? rest.slice(0, sep) : 'SPEECH_ERR',
            error: sep > 0 ? rest.slice(sep + 1) : rest
          });
          return;
        }
        if (code === null) {
          finish({ ok: false, code: 'CANCELLED', error: 'Listening stopped.' });
          return;
        }
        finish({
          ok: false,
          code: 'NO_OUTPUT',
          error: stderr.trim() || 'Could not hear speech. Check your microphone and try again.'
        });
      });
    });
  }
}

module.exports = { OfflineVoiceRecognizer };

'use strict';

const { execFile } = require('node:child_process');

const MEDIA_VK = Object.freeze({
  play_pause: 0xB3,
  next: 0xB0,
  prev: 0xB1,
  vol_mute: 0xAD,
  vol_down: 0xAE,
  vol_up: 0xAF
});

function runPowerShell(script, { timeoutMs = 4500, maxBuffer = 64 * 1024 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, stdout: '', error: 'Windows-only system helper.' });
      return;
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: String(stdout || ''), error: String(stderr || err.message || 'PowerShell failed').trim() });
          return;
        }
        resolve({ ok: true, stdout: String(stdout || '').trim(), error: null });
      }
    );
  });
}

// Pure hardcoded C# CoreAudio IAudioEndpointVolume helper — zero user input interpolated.
const AUDIO_ENDPOINT_CS = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f0(); int f1(); int f2(); int f3();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int f5();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int f7(); int f8(); int f9(); int f10();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev);
}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int f();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject {}
public static class PrimeAudio {
  static IAudioEndpointVolume Vol() {
    var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev = null;
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume epv = null;
    var iid = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, 0, out epv));
    return epv;
  }
  public static string Get() {
    var v = Vol();
    float lvl; bool muted;
    v.GetMasterVolumeLevelScalar(out lvl);
    v.GetMute(out muted);
    return (int)Math.Round(lvl * 100.0) + "|" + (muted ? "1" : "0");
  }
  public static string Set(float scalar) {
    var v = Vol();
    v.SetMasterVolumeLevelScalar(scalar, Guid.Empty);
    return Get();
  }
  public static string Mute(bool muted) {
    var v = Vol();
    v.SetMute(muted, Guid.Empty);
    return Get();
  }
}
'@
`;

function buildAudioScript(action, value = 0) {
  const safeVal = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  const call = action === 'set'
    ? `[PrimeAudio]::Set([float](${safeVal}/100.0))`
    : action === 'mute'
      ? `[PrimeAudio]::Mute($true)`
      : action === 'unmute'
        ? `[PrimeAudio]::Mute($false)`
        : `[PrimeAudio]::Get()`;

  return `${AUDIO_ENDPOINT_CS}\n${call}`;
}

async function getBatteryStatus({ runPs = runPowerShell } = {}) {
  const res = await runPs(
    '$b = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining)|$($b.BatteryStatus)" } else { "AC" }'
  );
  if (!res.ok || !res.stdout) return { available: false, percent: null, charging: false, statusText: 'AC Power' };
  const line = res.stdout.trim();
  if (line === 'AC') return { available: false, percent: null, charging: true, statusText: 'AC Power' };
  const [pctRaw, statusRaw] = line.split('|');
  const percent = Number.isFinite(Number(pctRaw)) ? Math.max(0, Math.min(100, Number(pctRaw))) : null;
  const code = Number(statusRaw);
  // Win32_Battery BatteryStatus: 2=AC/Charging, 6=Charging, 7=Charging+High, 8=Charging+Low, 9=Charging+Critical
  const charging = [2, 6, 7, 8, 9].includes(code);
  return {
    available: percent !== null,
    percent,
    charging,
    statusText: percent === null ? 'Unknown' : `${percent}%${charging ? ' · Charging' : ''}`
  };
}

function parseAudioOutput(out) {
  const m = String(out || '').trim().match(/(\d{1,3})\|([01])/);
  if (!m) return null;
  return { level: Math.max(0, Math.min(100, Number(m[1]))), muted: m[2] === '1' };
}

async function getVolumeStatus({ runPs = runPowerShell } = {}) {
  const res = await runPs(buildAudioScript('get'));
  const parsed = res.ok ? parseAudioOutput(res.stdout) : null;
  return parsed || { level: null, muted: false, available: false };
}

async function setVolume(level, { runPs = runPowerShell } = {}) {
  const target = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
  const res = await runPs(buildAudioScript('set', target));
  const parsed = res.ok ? parseAudioOutput(res.stdout) : null;
  return parsed ? { ...parsed, available: true } : { level: target, muted: false, available: false, error: res.error };
}

async function setMuted(muted, { runPs = runPowerShell } = {}) {
  const res = await runPs(buildAudioScript(muted ? 'mute' : 'unmute'));
  const parsed = res.ok ? parseAudioOutput(res.stdout) : null;
  return parsed ? { ...parsed, available: true } : { level: null, muted: Boolean(muted), available: false, error: res.error };
}

async function sendMediaKey(action, { runPs = runPowerShell } = {}) {
  const vk = MEDIA_VK[action];
  if (!vk) return { ok: false, error: 'Unsupported media key action.' };
  const script = `Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class PK { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo); }'; [PK]::keybd_event(${vk}, 0, 0, [UIntPtr]::Zero); [PK]::keybd_event(${vk}, 0, 2, [UIntPtr]::Zero); 'OK'`;
  const res = await runPs(script, { timeoutMs: 3000 });
  return { ok: Boolean(res.ok), action, ...(res.error ? { error: res.error } : {}) };
}

function stripEmojisAndMarkdown(text) {
  return String(text || '')
    // Never read UI metadata lines aloud
    .replace(/^Heard:\s*"[^"]*"(?:\s*·\s*\d+%)?\s*$/gim, ' ')
    .replace(/^Sources:\s*.*$/gim, ' ')
    .replace(/^Error:\s*/gim, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '')
    .replace(/[*_`#>~•·]+/g, ' ')
    // Clean repeated noisy punctuation (",,,", "..", "...", "---")
    .replace(/,{2,}/g, ', ')
    .replace(/\.{2,}/g, '. ')
    .replace(/[-_]{2,}/g, ' ')
    .replace(/[;:]{2,}/g, '. ')
    .replace(/\s*→\s*|\s*->\s*/g, ', ')
    // Speak common tech words & acronyms clearly instead of garbling "AI" or "UI"
    .replace(/\bVS\s+Code\b/gi, 'V S Code')
    .replace(/\bAI\b/g, 'A I')
    .replace(/\bUI\b/g, 'U I')
    .replace(/\bPC\b/g, 'P C')
    .replace(/\bAPI\b/g, 'A P I')
    .replace(/\bURL\b/g, 'U R L')
    .replace(/\bCPU\b/g, 'C P U')
    .replace(/\bRAM\b/g, 'R A M')
    .replace(/\bGPU\b/g, 'G P U')
    .replace(/\be\.g\./gi, 'for example')
    .replace(/\bi\.e\./gi, 'that is')
    .replace(/\betc\./gi, 'et cetera')
    .replace(/\bvs\./gi, 'versus')
    .replace(/&/g, ' and ')
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/["“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildNaturalSsml(text, voiceName, lang) {
  const sentences = String(text || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const body = sentences.map((s) => escapeXml(s)).join('<break time="170ms"/> ');
  const xmlLang = /^[a-z]{2}-[A-Z]{2}$/.test(String(lang || '')) ? lang : 'en-IN';
  const voiceAttr = voiceName ? ` name="${escapeXml(voiceName)}"` : '';
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlLang}"><voice${voiceAttr}><prosody rate="1.0" pitch="0%">${body}</prosody></voice></speak>`;
}

/**
 * Synthesizes smooth natural female speech using modern Windows OneCore (Microsoft Heera en-IN / Susan / Hazel)
 * with SSML prosody & natural sentence pauses so sentences flow smoothly instead of word-by-word!
 */
async function synthesizeNaturalSpeech(text, { runPs = runPowerShell } = {}) {
  const clean = stripEmojisAndMarkdown(text).slice(0, 1400);
  if (!clean) return { ok: false, error: 'Empty speech text.' };
  const b64 = Buffer.from(clean, 'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop'
$msg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'))
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  Function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
  }
  [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime] | Out-Null
  $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  $voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
  $pick = $voices | Where-Object { $_.DisplayName -match 'Neerja|Heera|Aria|Jenny' -and $_.Gender -eq 'Female' } | Select-Object -First 1
  if (-not $pick) { $pick = $voices | Where-Object { $_.DisplayName -match 'Susan|Sonia|Hazel' -and $_.Gender -eq 'Female' } | Select-Object -First 1 }
  if (-not $pick) { $pick = $voices | Where-Object { $_.Gender -eq 'Female' } | Select-Object -First 1 }
  if ($pick) { $synth.Voice = $pick }
  $vname = if ($pick) { $pick.DisplayName } else { 'default' }
  $vlang = if ($pick) { $pick.Language } else { 'en-IN' }
  $escaped = [System.Security.SecurityElement]::Escape($msg)
  $escaped = $escaped -replace '([.!?])\\s+', '$1<break time="170ms"/> '
  $ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='$vlang'><prosody rate='1.0' pitch='0%'>$escaped</prosody></speak>"
  try {
    $stream = Await ($synth.SynthesizeSsmlToStreamAsync($ssml)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  } catch {
    $stream = Await ($synth.SynthesizeTextToStreamAsync($msg)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  }
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $len = [uint32]$stream.Size
  Await ($reader.LoadAsync($len)) ([uint32]) | Out-Null
  $bytes = New-Object byte[] $len
  $reader.ReadBytes($bytes)
  $outB64 = [Convert]::ToBase64String($bytes)
  Write-Output "WAV:$vname|$outB64"
} catch {
  $em = $_.Exception.Message -replace '[\\r\\n]+', ' '
  Write-Output "ERR:$em"
}
`;
  const res = await runPs(script, { timeoutMs: 22_000, maxBuffer: 14 * 1024 * 1024 });
  const line = res.ok ? res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '' : '';
  if (line.startsWith('WAV:')) {
    const rest = line.slice(4);
    const sep = rest.indexOf('|');
    const voice = sep > 0 ? rest.slice(0, sep) : 'Windows OneCore';
    const wavB64 = sep > 0 ? rest.slice(sep + 1) : '';
    if (wavB64.length > 64) {
      return { ok: true, voice, dataUrl: `data:audio/wav;base64,${wavB64}` };
    }
  }
  return { ok: false, error: (line.startsWith('ERR:') ? line.slice(4) : res.error) || 'OneCore TTS unavailable.' };
}

async function speakTextWindows(text, { runPs = runPowerShell } = {}) {
  const clean = stripEmojisAndMarkdown(text).slice(0, 600);
  if (!clean) return { ok: false };
  const b64 = Buffer.from(clean, 'utf8').toString('base64');
  const script = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = 0; $s.Volume = 95; try { $v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -match 'Zira' } | Select-Object -First 1; if (-not $v) { $v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Gender -eq 'Female' } | Select-Object -First 1 }; if ($v) { $s.SelectVoice($v.VoiceInfo.Name) } } catch {}; $msg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')); $s.Speak($msg); 'OK'`;
  const res = await runPs(script, { timeoutMs: 20_000 });
  return { ok: Boolean(res.ok), ...(res.error ? { error: res.error } : {}) };
}

async function isFullscreenWindowActive({ runPs = runPowerShell } = {}) {
  if (process.platform !== 'win32') return false;
  // Checks whether the foreground window (excluding desktop, taskbar, and PRIME) covers the primary screen.
  const script = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PrimeFs {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  public static bool Check() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return false;
    var cls = new StringBuilder(64);
    GetClassName(h, cls, 64);
    string c = cls.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return false;
    var title = new StringBuilder(128);
    GetWindowText(h, title, 128);
    string t = title.ToString();
    if (t == "PRIME" || string.IsNullOrEmpty(t)) return false;
    RECT r;
    if (!GetWindowRect(h, out r)) return false;
    int sw = GetSystemMetrics(0);
    int sh = GetSystemMetrics(1);
    return r.Left <= 0 && r.Top <= 0 && r.Right >= sw && r.Bottom >= sh;
  }
}
'@
if ([PrimeFs]::Check()) { '1' } else { '0' }
`;
  const res = await runPs(script, { timeoutMs: 2500 });
  return Boolean(res.ok && res.stdout.trim() === '1');
}

module.exports = {
  getBatteryStatus,
  getVolumeStatus,
  setVolume,
  setMuted,
  sendMediaKey,
  speakTextWindows,
  synthesizeNaturalSpeech,
  stripEmojisAndMarkdown,
  isFullscreenWindowActive,
  parseAudioOutput
};

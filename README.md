# PRIME v1.0

A lightweight, local Windows desktop AI companion powered by **PRIME Alpha**.

This is the focused **Public v1.0** release — designed to stay fast, safe, and minimal while future updates expand capabilities over time.

## What's Included in v1.0

- **Living Floating Companion** — Draggable desktop mascot with cursor-tracking eyes, natural blinking, and a frosty glass popup.
- **270° Speedometer Ignition** — Push-to-start cluster with live RPM sweep and authentic V12 startup audio. PRIME Alpha stays asleep until you start it.
- **PRIME Alpha Local Chat** — Streaming English & Hinglish replies running locally on `127.0.0.1` with zero API keys or cloud lock-in.
- **Quick Notes** — Atomic local sticky notes stored in `%LOCALAPPDATA%\PRIME-v1\notes.json`.
- **Offline Voice & Speech** — Push-to-talk via Windows speech recognition (`Ctrl+Shift+V`) and smooth sentence-streaming voice output.
- **Allowlisted Windows Shortcuts** — Time, date, battery, volume, mute, media controls, and launching Chrome, Edge, Notepad, Calculator, Explorer, Paint, or Settings.

## Easy Setup (No Node.js or npm Needed!)

1. Download **`PRIME-Setup-1.0.0-x64.exe`** (`117.2 MB`) from the [GitHub Release v1.0.0](https://github.com/Primesrx/PRIME-Public-v1/releases/tag/v1.0.0) or the [PRIME website](https://primesrx.github.io/PRIME-Public-v1/).
2. Double-click the installer — the Windows setup wizard shows live installation progress (`0–100%`) and creates Start Menu & Desktop shortcuts automatically.
3. Verify checksum (optional, PowerShell):
   ```powershell
   Get-FileHash .\PRIME-Setup-1.0.0-x64.exe -Algorithm SHA256
   ```
   Expected SHA-256: `87AF015741440B29B776750E62DC68DA1F373547EC706CED793D1E6AF8C539BD`

## Running Locally (Developers Only)

Requires Node.js 20+ on Windows:

```powershell
npm install
npm run check
npm start
```

To build a Windows installer (`.exe`):

```powershell
npm run build:win
```

Output is written to `dist/` (excluded from Git).

## Enabling Local AI (`PRIME Alpha`)

Public source releases keep large binary weights out of Git. Place your local **PRIME Alpha** runtime and model files in:

```text
local-ai/
  engine/prime-alpha-engine.exe
  models/<your-model-file>
```

When present, tapping **Start** on the speedometer launches PRIME Alpha strictly on loopback (`127.0.0.1:8089`).

## Security & Website

- Hardened GitHub Pages website lives in `docs/` (`connect-src 'none'`, zero trackers, zero external CDNs).
- See [SECURITY.md](./SECURITY.md) for the security model and checksum verification.
- See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for open-source and audio attributions.
- See [PUBLISH_GITHUB.md](./PUBLISH_GITHUB.md) for GitHub Desktop publishing steps.

## Credits

All app development credits belong to the **LocalHost App Development Team**.

- Discord Server: [https://discord.gg/RgnWCn5E9t](https://discord.gg/RgnWCn5E9t)

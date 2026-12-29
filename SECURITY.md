# Security Policy

PRIME v1.0 is built with a strict, minimal attack surface.

## Desktop Application Security

- **Electron isolation:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- **Strict CSP:** `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'`.
- **IPC hardening:** Every IPC request validates the sender `webContents` and exact `file://` URL, and checks `op` against an explicit `ALLOWED_OPS` allowlist.
- **Navigation lockout:** External window opening is denied; unexpected navigation is prevented.
- **Loopback-only inference:** PRIME Alpha binds exclusively to `127.0.0.1` — never `0.0.0.0` or public interfaces.
- **No arbitrary command execution:** App launching accepts only a fixed map of standard Windows executables (Chrome, Edge, Notepad, Calculator, Explorer, Paint, Settings) with zero shell interpolation.
- **Safe DOM rendering:** Renderer code uses `textContent` and `createElement` only — zero `innerHTML`, `outerHTML`, `eval`, or dynamic code execution.

## Public Website (`docs/`) Security

- Static HTML/CSS/JS only — zero backend, zero database, zero cookies, zero analytics.
- Strict meta CSP with `connect-src 'none'`, `form-action 'none'`, `object-src 'none'`, and `base-uri 'none'`.
- `referrer="no-referrer"` and zero external CDNs, fonts, or third-party scripts.
- All download links are validated to require `https://github.com/`.

## Verifying Downloads

Public alpha builds are currently **unsigned**. Windows SmartScreen may show an "Unknown publisher" notice on first launch.

Always verify the SHA-256 checksum published on the GitHub Releases page before running an installer:

```powershell
Get-FileHash .\PRIME-Setup-1.0.0-x64.exe -Algorithm SHA256
```

## Reporting a Vulnerability

If you discover a security issue in PRIME v1.0, please report it privately via GitHub Security Advisories or contact the repository maintainer before disclosing publicly.

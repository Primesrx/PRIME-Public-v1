# Publish PRIME v1.0 with GitHub Desktop

Your public repository is cleanly initialized and ready to publish.

## Step 1 — Add the Repository in GitHub Desktop

1. Open **GitHub Desktop**.
2. Click **File → Add local repository…**
3. Select the **`PRIME-Public-v1`** folder on your computer.
4. Click **Add repository**.

## Step 2 — Publish to GitHub

1. Click **Publish repository** in the top bar.
2. Name it (e.g., `prime-public`).
3. Leave **"Keep this code private"** unchecked (or keep it private first to double-check before switching to Public).
4. Click **Publish repository**.

## Step 3 — Turn On Your Website (GitHub Pages)

1. On GitHub.com, open your repository → **Settings → Pages**.
2. Under **Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main`
   - **Folder:** `/docs`
3. Click **Save**.
4. After ~1 minute, your hardened website goes live at:
   `https://<your-username>.github.io/<repo-name>/`

## Step 4 — Publish the Windows Installer (Optional, Recommended)

Never commit large `.exe`, `.dll`, or model weight files into Git. Instead:

1. Build the installer locally:
   ```powershell
   npm install
   npm run build:win
   ```
2. Compute its SHA-256 hash:
   ```powershell
   Get-FileHash .\dist\PRIME-Setup-1.0.0-x64.exe -Algorithm SHA256
   ```
3. On GitHub.com → **Releases → Draft a new release** → tag `v1.0.0` → upload `PRIME-Setup-1.0.0-x64.exe`.
4. Open `docs/app.js`, paste the HTTPS download URL, release page URL, and SHA-256 hash into `DOWNLOAD_CONFIG`, then commit & push via GitHub Desktop.

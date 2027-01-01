# Teamux 🐧🪟

<p align="center">
  <img src="assets/icon.png" alt="Teamux Logo" width="128" height="128" />
</p>

<p align="center">
  <strong>Unofficial Microsoft Teams desktop client for Linux and Windows with Adaptive Network Guardian, Low-Hardware Mode, Studio Camera, and Hardened Isolation.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
  <a href="#"><img src="https://img.shields.io/badge/version-v2.3.0-indigo.svg" alt="Version v2.3.0"></a>
  <a href="https://snapcraft.io/teamux"><img src="https://img.shields.io/badge/snapcraft-teamux-orange.svg" alt="Snapcraft"></a>
  <a href="#"><img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20x64-lightgrey.svg" alt="Supported Platforms"></a>
</p>

> **Disclaimer:** Teamux is an unofficial project and is not affiliated with or endorsed by Microsoft. Microsoft Teams is a trademark of Microsoft Corporation.

---

## ✨ What's New in v2.3.0

- 🔐 **Encrypted sign-in:** session cookies are encrypted with your operating system's key store. Released builds have no Developer Tools, remote debugging or Node.js command line.
- 🏫 **Shared PC mode:** the sign-in stays in memory and is gone when Teamux closes, even after a power cut.
- 🔒 **New Privacy Lock:** a **Lock** button at the bottom right of the window (or `Ctrl+L`). It runs outside the Teams page, stays locked after Teamux is closed or killed, uses a 6 to 12 digit PIN and makes wrong guesses wait.
- 🔄 **Updates:** the Windows Setup version and the AppImage download and install updates after asking you; other downloads tell you when a new version exists. Microsoft Store and Snap versions are updated by their store.
- 🛰️ **Network Guardian for satellite links:** long distance alone no longer lowers video quality, quality drops one step at a time, and it always works its way back up. Shared screens stay readable.
- 🖥️ **Screen sharing:** computer sound is shared only if you tick the box.
- 🧰 **For IT:** [a settings file](docs/IT_SETTINGS.md) for managed computers, and [checksums and build attestations](SECURITY.md#checking-a-download) for every download.
- 🐛 **Fixed:** switching the account profile closed Teamux. Closing Teamux during a meeting now asks first, instead of stopping the camera and later claiming that Teams is not responding. Screen sharing on Wayland asks only once.
- 📷 **Camera effects start switched off.** Turn on Beauty Filter or Studio Lighting in Studio if you want them. Your saved choices are kept.

**When you update:** a 4-digit PIN keeps working; a new PIN needs at least 6 digits. On Linux you may have to sign in again once.

### Earlier in v2.2.3

- 🔔 **Early warning when Teams changes:** a local selector canary logs `[Teamux Canary]` and shows a small dismissible note when a Teams page hook Teamux relies on stops matching, plus a weekly signed-out compatibility check on GitHub Actions (see **Keeping Up With Teams Changes**).
- 🔐 **Security updates:**
  - Electron 45.8.2 (Chromium 156.0.8078.159) with the latest Chromium security fixes.
  - Only Microsoft Teams and Microsoft sign-in pages can open as a whole window inside Teamux. Other links (SharePoint, OneDrive, Office and other Microsoft pages) open in your browser, where you can see the address; they still work as embedded previews inside Teams.
  - The start URL, `msteams:` links and the Settings Teams URL accept only the three Teams web apps.
  - Build tools updated (cross-spawn 7.1.2).

### Earlier in v2.2.2

- 🛡️ **Hardening for Meeting Pop-Outs & Connectivity (Issue #1 Hardening):**
  - Hardened `about:blank` initial pop-out creation and recursive child-window navigation/fail-load handling, added `data:` subframe support, and expanded trusted Microsoft CDN/SSO/Skype host coverage (`office.net`, `msecnd.net`, `microsoftazuread-sso.com`, `msftidentity.com`, `skype.com`).
  - Derived Chromium User-Agent, `Sec-CH-UA` headers, and JS-visible `navigator.userAgentData` dynamically from the active Electron runtime.
  - Added an interactive offline/TLS connection error & retry screen when a main-frame Teams load fails instead of showing a silent dark window.
  - Added built-in `npm run lint` and `npm test` regression checks.
- 🪟 **Windows & Fresh Install Startup Fix (v2.2.1):**
  - Fixed `sanitizeWindowBounds()` crashing with `TypeError` when `windowBounds` lacked `x`/`y` coordinates on a fresh install, which prevented the main window and tray from appearing on first launch. Added startup error recovery and stricter Windows CI launch verification without `--no-sandbox`.
- 🔒 **Hardened Security & Main-Process Privacy Lock:**
  - `scrypt`-hashed 4-digit Privacy PIN (mode `0600` config), zero plaintext PIN in renderer, multi-window locking, reload/DevTools lock guards, strict origin-scoped media/display permissions (`teams.*` only), subframe navigation & `<webview>` blocking, `msteams://` deep links, and CSP-protected Settings/Picker UI.
- ⚡ **Performance & Pipeline Optimization:**
  - Cached offscreen Be Right Back & Audio-First canvases (~90% lower frame cost), cached CSS filters, O(1)-fast call detection without heavy DOM sweeps, clean mic/camera track cleanup, unified Wayland/X11 screen picker, and seamless Low-Hardware mid-call BRB track swapping.
- 🪟 **Pop-Out Multitasking During Active Meetings:**
  - Clicking **Calendar**, **Chat**, **Teams**, **Activity**, or **Calls** in the left rail (or pressing `Ctrl+1..6`) while in a meeting opens that section in a **separate Teamux window** without interrupting your meeting.
- ☕ **Be Right Back Slate (Un-Mirrored Self-View & 8 FPS Keep-Alive):**
  - Keeps WebRTC frames active at ~8 FPS and automatically un-mirrors Teams' local self-view CSS so **Be Right Back!** reads cleanly left-to-right for both you and everyone in the meeting.
- 🛡️ **Adaptive Network Guardian + Metered Hotspot Mode:**
  - Real-time WebRTC telemetry (RTT ping, packet loss, data saved MB counter) with dynamic 720p ➔ 480p ➔ 360p ➔ **Audio-First Mode** (0 kbps video upload) and 1-click **Metered Hotspot Mode**.
- 🎙️ **Branch Office Mic & Camera Tools:**
  - High-pass **Noise Filter (90Hz)**, **Push-to-Talk (`Ctrl+Space`)**, **Mirror Camera**, **Stepped Away Slate (`Ctrl+Shift+V`)**, **Loud Office Call Alert**, **Multi-Account Profile Switcher**, and built-in **Update Checker**.
- ✨ **Studio Camera & 5 Custom Themes:**
  - Beauty smoothing, studio lighting, vignette, tone grading, Hold-to-Compare, and 5 curated themes (Teams Default, OLED Midnight, Catppuccin Mocha, Nord Frost, Tokyo Night).

---

## 📦 Downloads & Installation (v2.3.0)

Download binaries from [Releases](https://github.com/quietbytehq/teamux/releases) or install via Snapcraft. The PDF user guides live in this repo under `docs/` (see **Documentation** below) — note the current v2.2.x releases do not bundle a guide PDF.

### 🐧 Linux
* **Snapcraft (Ubuntu / Fedora / Debian / Arch):**
  ```bash
  sudo snap install teamux
  ```
* **Universal AppImage:**
  ```bash
  chmod +x teamux-v2.3.0-linux-x86_64.AppImage
  ./teamux-v2.3.0-linux-x86_64.AppImage
  ```
* **Ubuntu / Debian (`.deb`):** `sudo apt install ./teamux-v2.3.0-linux-amd64.deb`
* **Arch Linux (`.pacman`):** `sudo pacman -U teamux-v2.3.0-linux-x64.pacman`
* **Portable Tarball (`.tar.gz`):** `tar -xvf teamux-v2.3.0-linux-x64.tar.gz`

In the snap, run `sudo snap connect teamux:password-manager-service` once so the saved sign-in can use your keyring.

### 🪟 Windows
* **Microsoft Store (recommended):** [Teamux](https://apps.microsoft.com/detail/9P13FKT3Q10S), signed by Microsoft and updated automatically.
* **MSI Installer (Enterprise / Intune / GPO):** Download [`teamux-v2.3.0-windows-x64.msi`](https://github.com/quietbytehq/teamux/releases/download/v2.3.0/teamux-v2.3.0-windows-x64.msi)
* **Setup Installer (`.exe`):** Download [`teamux-v2.3.0-windows-setup-x64.exe`](https://github.com/quietbytehq/teamux/releases/download/v2.3.0/teamux-v2.3.0-windows-setup-x64.exe)
* **Portable Executable:** Download and double-click [`teamux-v2.3.0-windows-portable-x64.exe`](https://github.com/quietbytehq/teamux/releases/download/v2.3.0/teamux-v2.3.0-windows-portable-x64.exe) (no installation or admin rights required).
* **Standalone Zip:** Extract [`teamux-v2.3.0-windows-x64.zip`](https://github.com/quietbytehq/teamux/releases/download/v2.3.0/teamux-v2.3.0-windows-x64.zip) and run `Teamux.exe`.

---

## 📖 Documentation

- **[Security](SECURITY.md)**, **[Privacy policy](PRIVACY.md)**, **[Settings for IT departments](docs/IT_SETTINGS.md)**
- **User guide (v2.0.0):** [docs/Teamux_User_Guide_v2.0.0.pdf](docs/Teamux_User_Guide_v2.0.0.pdf)
- **Visual user guide (v1.0.0):** [docs/Teamux_Visual_User_Guide_v1.0.0.pdf](docs/Teamux_Visual_User_Guide_v1.0.0.pdf)
- **User guide (v1.0.0):** [docs/Teamux_User_Guide_v1.0.0.pdf](docs/Teamux_User_Guide_v1.0.0.pdf)
- **Admin guide (v1.0.0):** [docs/Teamux_Admin_Guide_v1.0.0.pdf](docs/Teamux_Admin_Guide_v1.0.0.pdf)

## 🛠️ Building from Source
```bash
git clone https://github.com/quietbytehq/teamux.git
cd teamux
npm install
npm run dist        # Builds all Linux & Windows targets
```

## 🔔 Keeping Up With Teams Changes

Teamux wraps the Teams web app, so a Microsoft update can rename the page hooks some Teamux features rely on. Two early warnings catch this:

- **Selector canary (in the app):** if a hook Teamux expects (call controls during a call, the left app bar, theme layout areas) stops matching for a minute, Teamux logs one `[Teamux Canary] <feature>: selector not found` line and shows a small dismissible notice naming the feature. It is local only: nothing is sent anywhere.
- **Weekly check (GitHub Actions):** `.github/workflows/weekly-teams-check.yml` runs every Monday and on demand. It runs lint, unit and smoke tests, then loads the real Teams site signed out with the shipped Electron and fails on an "update your browser" message, a navigation to a host outside the trusted list, a `[Teamux Security] Blocked` or `Denied permission` log, or a load failure.

Run the same checks locally:

```bash
npm run lint && npm test
xvfb-run -a npm run test:smoke        # needs a display; xvfb-run on headless Linux
xvfb-run -a npm run test:lock         # attacks the Privacy Lock and Shared PC mode
xvfb-run -a npm run test:live         # signed-out live load of teams.cloud.microsoft
xvfb-run -a npm run test:app-log      # starts the real app for 60 s and checks its log
```

When the canary fires, run Teamux from source (`npm start`; released builds have no Developer Tools), open **View ➔ Toggle Developer Tools**, inspect the affected Teams control, and update its selector in `src/preload/teams-preload.js`.

## 📄 License
Licensed under the **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

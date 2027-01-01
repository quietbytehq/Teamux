// src/main/updater.js
// Update delivery for copies of Teamux that no app store manages.
//  - Windows Setup .exe and Linux AppImage: electron-updater downloads from GitHub Releases over
//    HTTPS, checks the SHA-512 in the release metadata, and installs only after the user agrees.
//  - MSI, portable, zip, deb, pacman, tar.gz: Teamux says a new version exists and opens the page.
// Microsoft Store and Snap copies never reach this code (see distribution.js).

const https = require('https');
const { app } = require('electron');

const RELEASES_PAGE = 'https://github.com/quietbytehq/Teamux/releases/latest';
const MAX_RESPONSE_BYTES = 512 * 1024;
const FIRST_CHECK_MS = 45 * 1000;
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '');
  const [corePart, prePart] = clean.split('-', 2);
  const nums = corePart.split('.').map((n) => parseInt(n, 10) || 0);
  return { major: nums[0] || 0, minor: nums[1] || 0, patch: nums[2] || 0, pre: prePart || '' };
}

function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

// GET a small JSON document. Gives up on a non-200 answer, a slow server or an oversized body.
function fetchJson(options, { maxBytes = MAX_RESPONSE_BYTES, timeoutMs = 10000, get = https.get } = {}) {
  return new Promise((resolve, reject) => {
    const req = get(options, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          reject(new Error('Response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { reject(err); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Timed out')), timeoutMs);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
  });
}

function createUpdater({ method, isAutomaticAllowed, isBusy, ask, openUrl, beforeInstall }) {
  let autoUpdater = null;
  let running = false;
  let downloadedVersion = null;
  const offered = new Set(); // automatic checks offer each version once per run

  function engine() {
    if (autoUpdater) return autoUpdater;
    // Chosen here rather than guessed by electron-updater, which trusts a marker file that the .deb
    // build step leaves in the shared build folder.
    const { AppImageUpdater, NsisUpdater } = require('electron-updater');
    autoUpdater = process.platform === 'win32' ? new NsisUpdater() : new AppImageUpdater();
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = {
      info() {}, debug() {},
      warn: (m) => console.warn('[Teamux Update]', String(m).slice(0, 300)),
      error: (m) => console.error('[Teamux Update]', String(m).slice(0, 300))
    };
    autoUpdater.on('error', () => {}); // reported by the awaited calls below
    return autoUpdater;
  }

  async function findLatest() {
    if (method === 'self') {
      const result = await engine().checkForUpdates();
      return result && result.updateInfo ? result.updateInfo.version : null;
    }
    const data = await fetchJson({
      hostname: 'api.github.com',
      path: '/repos/quietbytehq/Teamux/releases/latest',
      headers: { 'User-Agent': `Teamux/${app.getVersion()}`, Accept: 'application/vnd.github+json' }
    });
    return data && typeof data.tag_name === 'string' ? data.tag_name.slice(0, 40) : null;
  }

  async function offerRestart(version) {
    const choice = await ask({
      type: 'info',
      title: 'Teamux Update Ready',
      message: `Teamux v${version} is ready to install.`,
      detail: 'Restart now, or keep working: it is installed the next time you quit Teamux.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 1,
      cancelId: 1
    });
    if (choice === 0) {
      beforeInstall();
      engine().quitAndInstall(false, true);
    }
  }

  async function check(silent) {
    if (running) return;
    if (silent && (!isAutomaticAllowed() || isBusy())) return;
    running = true;
    const current = app.getVersion();
    try {
      if (downloadedVersion) {
        if (!silent) await offerRestart(downloadedVersion);
        return;
      }
      const latest = await findLatest();
      if (!latest) throw new Error('No release found');
      const version = latest.replace(/^v/i, '');
      if (compareVersions(version, current) <= 0) {
        if (!silent) await ask({ type: 'info', title: 'Teamux Up to Date', message: `You are on the latest version (v${current}).` });
        return;
      }
      if (silent && (offered.has(version) || isBusy())) return;
      offered.add(version);

      if (method !== 'self') {
        const choice = await ask({
          type: 'info',
          title: 'Teamux Update Available',
          message: `Teamux v${version} is available.`,
          detail: `You have v${current}. This type of installation is updated by downloading the new version.`,
          buttons: ['Open Download Page', 'Later'], defaultId: 0, cancelId: 1
        });
        if (choice === 0) openUrl(RELEASES_PAGE);
        return;
      }
      const choice = await ask({
        type: 'info',
        title: 'Teamux Update Available',
        message: `Teamux v${version} is available.`,
        detail: `You have v${current}. Teamux can download it in the background while you work.`,
        buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1
      });
      if (choice !== 0) return;
      await engine().downloadUpdate();
      downloadedVersion = version;
      if (!isBusy()) await offerRestart(version);
    } catch (err) {
      console.warn('[Teamux Update] Check failed:', err && err.message ? String(err.message).slice(0, 200) : err);
      if (!silent) {
        await ask({
          type: 'warning',
          title: 'Update Check Failed',
          message: 'Teamux could not get the update from GitHub.',
          detail: 'Please check your internet connection and try again.'
        });
      }
    } finally {
      running = false;
    }
  }

  return {
    check,
    startSchedule() {
      const first = setTimeout(() => check(true), FIRST_CHECK_MS);
      const daily = setInterval(() => check(true), CHECK_EVERY_MS);
      if (first.unref) first.unref();
      if (daily.unref) daily.unref();
    }
  };
}

module.exports = { createUpdater, fetchJson, compareVersions, parseSemver };

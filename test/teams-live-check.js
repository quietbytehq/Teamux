// test/teams-live-check.js
// Weekly signed-out live check against the real Microsoft Teams web app (run under Electron + xvfb).
// It never signs in and never types anything. It loads Teams with Teamux's real User-Agent, Client Hints,
// permission and navigation policy, follows the redirect to the Microsoft sign-in page, and fails if:
//   - Teams or the sign-in page shows an "unsupported / update your browser" message,
//   - a main-frame or subframe navigation goes to a host outside Teamux's trusted list (a new Teams domain?),
//   - a "[Teamux Security] Blocked" or "Denied permission" line is logged,
//   - the main frame fails to load, or no sign-in page / Teams shell appears in time.
// Output: a JSON summary on stdout (and in $LIVE_CHECK_REPORT if set). Exit code 0 = pass, 1 = fail.

const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { setupUserAgent, CHROME_VERSION } = require('../src/main/user-agent');
const { setupMediaHandlers } = require('../src/main/media-handler');
const { isTrustedOrigin, isFrameUrlAllowedForSubframe } = require('../src/main/security-policy');

const START_URL = process.env.TEAMS_START_URL || 'https://teams.cloud.microsoft/';
const TIMEOUT_MS = Number(process.env.LIVE_CHECK_TIMEOUT_MS) || 120000;
const UNSUPPORTED_BROWSER_RE = /(browser (?:is not|isn't|is no longer) supported|unsupported browser|update your browser|upgrade your browser|switch to a supported browser|this version of (?:your )?browser is(?: no longer)? supported)/i;
const SIGN_IN_HOST_RE = /(^|\.)(login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com)$/i;

const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'teamux-live-check-'));
app.setPath('userData', tempUserData);

const problems = [];
const securityLogs = [];
const visitedHosts = new Set();

const origWarn = console.warn.bind(console);
console.warn = (...args) => {
  const line = args.map(String).join(' ');
  if (/\[Teamux Security\] (Blocked|Denied permission)/.test(line)) securityLogs.push(line.slice(0, 200));
  origWarn(...args);
};

const hostOf = (url) => { try { return new URL(url).hostname; } catch (_) { return ''; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function finish(result) {
  const summary = {
    pass: problems.length === 0,
    chromeVersion: CHROME_VERSION,
    electronVersion: process.versions.electron,
    startUrl: START_URL,
    reached: result.reached || null,
    finalHost: result.finalHost || null,
    visitedHosts: Array.from(visitedHosts).sort(),
    securityLogs,
    problems
  };
  const json = JSON.stringify(summary, null, 2);
  console.log(`TEAMS LIVE CHECK ${summary.pass ? 'PASSED' : 'FAILED'}:\n${json}`);
  if (process.env.LIVE_CHECK_REPORT) {
    try { fs.writeFileSync(process.env.LIVE_CHECK_REPORT, json); } catch (_) {}
  }
  try { fs.rmSync(tempUserData, { recursive: true, force: true }); } catch (_) {}
  app.exit(summary.pass ? 0 : 1);
}

app.whenReady().then(async () => {
  const liveSession = session.fromPartition('persist:teamux_live_check');
  setupUserAgent(liveSession);
  setupMediaHandlers(liveSession, () => null);

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, '../src/preload/teams-preload.js'),
      partition: 'persist:teamux_live_check',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });

  // Same rules as attachNavigationSecurity() in src/main/index.js, but record instead of opening a browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank' || isTrustedOrigin(url)) return { action: 'allow' };
    problems.push(`Pop-up to untrusted host blocked: ${hostOf(url)}`);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== 'about:blank' && !isTrustedOrigin(url)) {
      event.preventDefault();
      problems.push(`Main-frame navigation to untrusted host blocked: ${hostOf(url)} (new Teams or sign-in domain?)`);
    }
  });
  win.webContents.on('will-frame-navigate', (event) => {
    const url = event.url || '';
    if (event.isMainFrame) return;
    if (!isFrameUrlAllowedForSubframe(url)) {
      event.preventDefault();
      problems.push(`Subframe navigation to untrusted host blocked: ${hostOf(url) || url.slice(0, 40)}`);
    }
  });
  win.webContents.on('did-navigate', (_e, url) => visitedHosts.add(hostOf(url)));
  win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    problems.push(`Main frame failed to load (${errorCode} ${errorDescription}): ${hostOf(validatedURL)}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => problems.push(`Renderer crashed: ${details.reason}`));

  win.loadURL(START_URL).catch(() => {});

  const deadline = Date.now() + TIMEOUT_MS;
  let reached = null;
  let finalHost = '';
  while (Date.now() < deadline) {
    await sleep(3000);
    if (win.isDestroyed()) break;
    finalHost = hostOf(win.webContents.getURL());
    let page = { text: '', tids: 0, hasEmailInput: false };
    try {
      page = await win.webContents.executeJavaScript(`({
        text: (document.body && document.body.innerText || '').slice(0, 20000),
        tids: document.querySelectorAll('[data-tid]').length,
        hasEmailInput: Boolean(document.querySelector('input[type="email"], input[name="loginfmt"]'))
      })`);
    } catch (_) {}
    const m = page.text.match(UNSUPPORTED_BROWSER_RE);
    if (m) {
      problems.push(`Unsupported-browser message on ${finalHost}: "${m[0]}"`);
      break;
    }
    if (SIGN_IN_HOST_RE.test(finalHost) && page.hasEmailInput) { reached = 'microsoft-sign-in'; break; }
    if (/(^|\.)teams\./i.test(finalHost) && page.tids >= 25) { reached = 'teams-shell'; break; }
    if (problems.length > 0) break;
  }

  if (!reached && problems.length === 0) {
    problems.push(`Neither the Microsoft sign-in page nor the Teams shell appeared within ${Math.round(TIMEOUT_MS / 1000)}s (last host: ${finalHost || 'none'})`);
  }
  if (reached) {
    // Give late redirects, permission prompts and security logs a moment to show up.
    await sleep(5000);
  }
  for (const line of securityLogs) problems.push(`Security log: ${line}`);
  finish({ reached, finalHost });
}).catch((err) => {
  problems.push(`Harness error: ${err && err.message}`);
  finish({});
});

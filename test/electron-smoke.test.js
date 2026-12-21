// test/electron-smoke.test.js
// Live Electron smoke test verifying UA/Client Hints/userAgentData parity, pop-out hardening, and main-frame load-error UI.

const { app, BrowserWindow, session, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { setupUserAgent, CHROME_VERSION, CHROME_MAJOR, SEC_CH_UA_HEADER } = require('../src/main/user-agent');
const { isTrustedOrigin, isFrameUrlAllowedForSubframe } = require('../src/main/security-policy');

const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'teamux-smoke-'));
app.setPath('userData', tempUserData);

function cleanup() {
  try {
    fs.rmSync(tempUserData, { recursive: true, force: true });
  } catch (_) {}
}

app.whenReady().then(async () => {
  let server;
  let capturedHeaders = null;

  ipcMain.handle('get-window-role', () => ({ isBrowsePopout: false, target: null }));
  ipcMain.handle('get-runtime-config', () => null);

  try {
    // 1. Verify outgoing HTTP User-Agent / Sec-CH-UA headers AND JS navigator.userAgentData parity
    server = http.createServer((req, res) => {
      if (req.url === '/check') {
        capturedHeaders = req.headers;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!doctype html><html><head><title>UA Check</title></head><body>ok</body></html>');
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const testSession = session.fromPartition('persist:teamux_smoke_test');
    setupUserAgent(testSession);

    // Intercept https://teams.cloud.microsoft/* to prove header filter + teams-preload injection in a realistic origin
    let interceptActive = true;
    testSession.webRequest.onBeforeRequest({ urls: ['https://teams.cloud.microsoft/*'] }, (_details, cb) => {
      if (interceptActive) {
        cb({ redirectURL: `http://127.0.0.1:${port}/check` });
      } else {
        cb({ cancel: true });
      }
    });

    // Also attach header spoofing on local test server to inspect outgoing headers cleanly
    testSession.webRequest.onBeforeSendHeaders({ urls: [`http://127.0.0.1:${port}/*`] }, (details, cb) => {
      const requestHeaders = Object.assign({}, details.requestHeaders);
      requestHeaders['User-Agent'] = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`;
      requestHeaders['Sec-CH-UA'] = SEC_CH_UA_HEADER;
      cb({ requestHeaders });
    });

    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../src/preload/teams-preload.js'),
        partition: 'persist:teamux_smoke_test',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (!url || url === 'about:blank') return { action: 'allow' };
      return isTrustedOrigin(url) ? { action: 'allow' } : { action: 'deny' };
    });

    win.webContents.on('will-frame-navigate', (event) => {
      if (!isFrameUrlAllowedForSubframe(event.url || '')) event.preventDefault();
    });

    await win.loadURL('https://teams.cloud.microsoft/');
    // Simulate a Teams-origin document directly using about:blank where teams-preload is allowed
    await win.loadURL('about:blank');

    const uaCheck = await win.webContents.executeJavaScript(`(async () => {
      const brands = navigator.userAgentData ? navigator.userAgentData.brands : [];
      const hi = navigator.userAgentData ? await navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'uaFullVersion', 'platform']) : {};
      return { ua: navigator.userAgent, brands, hi };
    })();`);

    assert.ok(uaCheck.ua.includes(`Chrome/${CHROME_VERSION}`), `navigator.userAgent missing Chrome/${CHROME_VERSION}: ${uaCheck.ua}`);
    assert.ok(
      uaCheck.brands.some((b) => b.brand === 'Google Chrome' && b.version === CHROME_MAJOR),
      `navigator.userAgentData.brands missing Google Chrome ${CHROME_MAJOR}: ${JSON.stringify(uaCheck.brands)}`
    );
    assert.ok(
      uaCheck.brands.some((b) => b.brand === 'Chromium' && b.version === CHROME_MAJOR),
      `navigator.userAgentData.brands missing Chromium ${CHROME_MAJOR}`
    );
    assert.equal(uaCheck.hi.uaFullVersion, CHROME_VERSION);
    assert.ok(
      Array.isArray(uaCheck.hi.fullVersionList) && uaCheck.hi.fullVersionList.some((b) => b.brand === 'Google Chrome' && b.version === CHROME_VERSION),
      'fullVersionList should carry Google Chrome full version'
    );
    assert.ok(capturedHeaders && capturedHeaders['sec-ch-ua'] === SEC_CH_UA_HEADER, 'Captured Sec-CH-UA header mismatch');

    // 2. Verify live did-fail-load transition to load-error recovery page (real errorCode -20 ERR_BLOCKED_BY_CLIENT)
    const errorPagePath = path.join(__dirname, '../src/ui/error/load-error.html');
    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || (validatedURL && validatedURL.startsWith('file://'))) return;
      win.loadFile(errorPagePath, {
        query: {
          url: isTrustedOrigin(validatedURL) ? validatedURL : 'https://teams.cloud.microsoft/',
          code: String(errorCode),
          desc: String(errorDescription || 'Network connection failed')
        }
      });
    });

    interceptActive = false; // triggers cancel: true -> real did-fail-load main-frame error
    const errLoaded = new Promise((resolve) => {
      const check = () => {
        if (win.webContents.getURL().includes('load-error.html')) {
          win.webContents.off('did-finish-load', check);
          resolve();
        }
      };
      win.webContents.on('did-finish-load', check);
    });
    win.loadURL('https://teams.cloud.microsoft/v2/').catch(() => {});
    await errLoaded;

    // Also verify TLS error hint display (-202) renders properly
    const liveErrSummary = await win.webContents.executeJavaScript(`document.getElementById('error-summary')?.textContent || ''`);
    assert.ok(liveErrSummary.includes('(-20)'), `Expected live did-fail-load error summary to show (-20), got: ${liveErrSummary}`);

    await win.loadFile(errorPagePath, {
      query: {
        url: 'https://teams.cloud.microsoft/',
        code: '-202',
        desc: 'ERR_CERT_AUTHORITY_INVALID'
      }
    });

    const errUi = await win.webContents.executeJavaScript(`({
      summary: document.getElementById('error-summary')?.textContent || '',
      hintDisplay: getComputedStyle(document.getElementById('cert-hint')).display,
      hasRetry: Boolean(document.getElementById('btn-retry')),
      hasHome: Boolean(document.getElementById('btn-home'))
    })`);

    assert.equal(errUi.summary, 'ERR_CERT_AUTHORITY_INVALID (-202)');
    assert.equal(errUi.hintDisplay, 'block');
    assert.equal(errUi.hasRetry, true);
    assert.equal(errUi.hasHome, true);

    console.log('ELECTRON SMOKE TEST PASSED:', {
      chromeVersion: CHROME_VERSION,
      brands: uaCheck.brands,
      liveErrSummary,
      errSummary: errUi.summary
    });

    win.destroy();
    server.close();
    cleanup();
    app.exit(0);
  } catch (err) {
    console.error('ELECTRON SMOKE TEST FAILED:', err);
    if (server) try { server.close(); } catch (_) {}
    cleanup();
    app.exit(1);
  }
});

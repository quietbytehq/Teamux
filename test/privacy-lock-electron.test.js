// test/privacy-lock-electron.test.js
// Runs the real app (src/main/index.js) with fake Teams pages and attacks the Privacy Lock and
// Shared PC mode the way a person at the desk, or a script on the Teams page, could.
// Needs a display: xvfb-run -a npm run test:lock

const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const phase = process.env.LOCK_TEST_PHASE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAKE_TEAMS = '<!doctype html><title>Fake Teams</title><body style="background:#0a0"><input id="chat" autofocus><script>'
  + 'document.cookie="auth=secret-session; Max-Age=86400; Secure; Path=/";window.keys=[];window.clicks=0;addEventListener("keydown",e=>keys.push(e.key),true);addEventListener("mousedown",()=>clicks++,true);'
  + '</script>';

if (!phase) {
  // Parent: run each phase in its own process against one profile, like quitting and reopening Teamux.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teamux-lock-'));
  let failed = false;
  for (const name of ['meeting-close', 'set-and-lock', 'after-kill', 'forgot', 'shared-on', 'shared-after']) {
    const args = process.argv.slice(1).filter((a) => a.startsWith('--'));
    const r = spawnSync(process.execPath, [...args, __filename], {
      env: Object.assign({}, process.env, { LOCK_TEST_PHASE: name, LOCK_TEST_DIR: dir }), encoding: 'utf8', timeout: 60000
    });
    const ok = (r.stdout || '').includes(`PHASE OK ${name}`);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
    if (!ok) { failed = true; console.log(r.stdout, r.stderr, r.signal); break; }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? 'PRIVACY LOCK TEST FAILED' : 'PRIVACY LOCK TEST PASSED');
  app.exit(failed ? 1 : 0);
} else {
  app.setPath('userData', process.env.LOCK_TEST_DIR);
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  const { dialog } = require('electron');
  const dialogs = [];
  let dialogAnswer = 0;
  dialog.showMessageBox = async (...args) => { dialogs.push(args.at(-1)); return { response: dialogAnswer }; };

  app.on('session-created', (ses) => ses.protocol.handle('https', () =>
    new Response(FAKE_TEAMS, { headers: { 'content-type': 'text/html' } })));
  require('../src/main/index.js');

  const mainWin = () => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('settings.html') && !w.getParentWindow());
  const lockContents = () => webContents.getAllWebContents().filter((c) => c.getURL().endsWith('/lock.html'));
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await sleep(100); }
    throw new Error(`Timed out: ${what}`);
  };
  const teamsLoaded = () => waitFor(() => mainWin() && mainWin().webContents.getURL().startsWith('https://teams.') && !mainWin().webContents.isLoading(), 'Teams page');
  const lockShown = () => waitFor(() => lockContents().length && !lockContents()[0].isLoading() && lockContents()[0], 'lock screen');
  const press = (wc, keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const enterPin = async (pin) => {
    const wc = lockContents()[0];
    return wc.executeJavaScript(`lockAPI.tryPin(${JSON.stringify(pin)})`).catch(() => ({ ok: true })); // view closes on success
  };
  const menuItem = (label) => {
    const walk = (items) => items.flatMap((i) => [i, ...(i.submenu ? walk(i.submenu.items) : [])]);
    return walk(require('electron').Menu.getApplicationMenu().items).find((i) => i.label === label);
  };
  const openSettings = async () => {
    menuItem('Preferences / Settings').click();
    const w = await waitFor(() => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('settings.html') && !x.webContents.isLoading()), 'settings');
    await sleep(300);
    return w;
  };
  const saveSettings = (w, changes) => w.webContents.executeJavaScript(
    `settingsAPI.getSettings().then((c) => settingsAPI.saveSettings(Object.assign(c, ${JSON.stringify(changes)})))`).catch(() => ({ ok: true }));
  const config = () => JSON.parse(fs.readFileSync(path.join(process.env.LOCK_TEST_DIR, 'teamux-config.json'), 'utf8'));
  const hasCookie = async (ses) => (await ses.cookies.get({ name: 'auth' })).length > 0;

  const phases = {
    // Closing during a meeting: Teams objects, the user decides, and staying must not harm the call.
    async 'meeting-close'() {
      await teamsLoaded();
      const w = mainWin();
      const wc = w.webContents;
      let answer = 0;
      const asked = [];
      dialog.showMessageBoxSync = (...a) => { asked.push(a.at(-1).title); return answer; };
      const startMeeting = async () => {
        await wc.executeJavaScript(`(async () => {
          window.cam = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
          addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'x'; });
        })()`, true);
      };
      const live = () => wc.executeJavaScript(`cam.getTracks().length === 2 && cam.getTracks().every((t) => t.readyState === 'live')`);
      await startMeeting();
      for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'left', clickCount: 1, x: 300, y: 300 });
      await sleep(300);

      w.close();
      await sleep(7000); // Electron used to report "unresponsive" five seconds later
      assert.deepEqual(asked, ['Leave Teams?']);
      assert.equal(dialogs.length, 0, `no false "not responding" message: ${JSON.stringify(dialogs)}`);
      assert.ok(!w.isDestroyed(), 'Stay keeps the window');
      assert.ok(await live(), 'camera and microphone keep running after Stay');

      app.quit();
      await sleep(2500); // the forced exit after 1.5 s must be cancelled too
      assert.equal(asked.length, 2);
      assert.ok(await live(), 'Ctrl+Q and Stay keeps the meeting');

      answer = 1;
      const closed = new Promise((r) => w.once('closed', r));
      w.close();
      await closed;
    },
    async 'set-and-lock'() {
      await teamsLoaded();
      let w = await openSettings();
      assert.equal((await saveSettings(w, { privacyPin: '1234' })).error, 'pin-format', '4-digit PINs are refused');
      assert.equal((await saveSettings(w, { privacyPin: '483920' })).ok, true);
      assert.equal((await saveSettings(w, { privacyPin: '999999', currentPin: '000000' })).error, 'pin-wrong');
      assert.equal((await saveSettings(w, { clearPrivacyPin: true })).error, 'pin-wrong', 'removing needs the PIN');

      // The visible Lock button, pressed with a real mouse click.
      const spot = await waitFor(() => mainWin().webContents.executeJavaScript(`(() => {
        const b = document.getElementById('teamux-lock-now'); if (!b) return null;
        const r = b.getBoundingClientRect(); const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
        return document.elementFromPoint(x, y) === b ? { x, y } : null; })()`), 'Lock button');
      for (const type of ['mouseDown', 'mouseUp']) mainWin().webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...spot });
      await lockShown();
      await sleep(500);
      const teams = mainWin().webContents;
      assert.ok(!BrowserWindow.getAllWindows().some((x) => x.webContents.getURL().endsWith('settings.html')), 'settings closed');

      // What a person sees: no green Teams page anywhere.
      const shot = (await mainWin().contentView.children.at(-1).webContents.capturePage());
      assert.ok(!shot.isEmpty());
      if (process.env.LOCK_TEST_SHOT) fs.writeFileSync(process.env.LOCK_TEST_SHOT, shot.toPNG());
      const view = mainWin().contentView.children.at(-1).getBounds();
      const [cw, ch] = mainWin().getContentSize();
      assert.deepEqual([view.x, view.y, view.width, view.height], [0, 0, cw, ch], 'covers the whole window');
      mainWin().setSize(1000, 700); await sleep(300);
      assert.deepEqual([mainWin().contentView.children.at(-1).getBounds().width], [mainWin().getContentSize()[0]], 'follows resizing');

      // A script on the Teams page cannot see or remove the lock, or check PINs.
      const probe = await teams.executeJavaScript(`({
        overlay: !!document.getElementById('teamux-privacy-lock'), pinApi: 'verifyPrivacyPin' in (window.teamuxBridge || {}), lockApi: typeof window.lockAPI })`);
      assert.deepEqual(probe, { overlay: false, pinApi: false, lockApi: 'undefined' });
      await teams.executeJavaScript('teamuxBridge.lockNow(); document.body.innerHTML = ""; window.focus(); 1');
      await sleep(200);
      assert.equal(lockContents().length, 1, 'the button never unlocks');

      // Keys aimed at the covered page do not arrive.
      for (const k of ['a', 'F5', 'F12', 'Tab']) press(teams, k);
      press(teams, 'R', ['control']);
      await sleep(300);
      assert.deepEqual(await teams.executeJavaScript('window.keys'), [], 'no key reached Teams (and it was not reloaded)');

      // Shortcuts and menu actions that used to matter.
      menuItem('Privacy Lock Screen').click();
      menuItem('Reload').click();
      menuItem('Preferences / Settings').click();
      await sleep(300);
      assert.equal(lockContents().length, 1, 'Ctrl+L does not open a PIN lock');
      assert.ok(!BrowserWindow.getAllWindows().some((x) => x.webContents.getURL().endsWith('settings.html')));

      // New windows opened by the page while locked are covered too.
      await teams.executeJavaScript(`window.open('https://teams.cloud.microsoft/popout'); 1`, true);
      await waitFor(() => lockContents().length === 2, 'pop-out is covered');

      // Wrong PINs, then a hard kill. One mistake came from Settings above, one from the missing PIN.
      for (let i = 0; i < 2; i++) assert.deepEqual(await enterPin('111111'), { ok: false, retryAfterMs: 0 });
      assert.equal((await enterPin('111111')).retryAfterMs, 30000, 'fifth mistake starts the wait');
      assert.equal((await enterPin('483920')).ok, false, 'even the right PIN waits');
      assert.equal(config().privacyLocked, true);
    },
    async 'after-kill'() {
      const lock = await lockShown();
      assert.equal(lockContents().length, 1);
      assert.ok(!mainWin().webContents.getURL().startsWith('https://teams.'), 'Teams is not even loaded before the PIN');
      const r = await enterPin('483920');
      assert.ok(!r.ok && r.retryAfterMs > 1000, 'the wait survived the restart');
      assert.ok(await lock.executeJavaScript(`document.getElementById('unlock').disabled`));
      const until = Date.now() + r.retryAfterMs;
      while (Date.now() < until) await sleep(500);
      await enterPin('483920');
      await teamsLoaded();
      assert.equal(lockContents().length, 0);
      assert.equal(config().privacyLocked, false);
      assert.equal(config().pinFailedAttempts, 0);
      assert.ok(await hasCookie(session.defaultSession));
      menuItem('Privacy Lock Screen').click();
      await lockShown();
    },
    async forgot() {
      const lock = await lockShown();
      await lock.executeJavaScript('lockAPI.forgotPin()');
      assert.equal(lockContents().length, 1, 'Cancel keeps it locked');
      assert.equal(dialogs.length, 1);
      const seen = [];
      const original = session.defaultSession.clearStorageData.bind(session.defaultSession);
      session.defaultSession.clearStorageData = async (...a) => { await original(...a); seen.push(await hasCookie(session.defaultSession), lockContents().length); };
      dialogAnswer = 1;
      lock.executeJavaScript('lockAPI.forgotPin()').catch(() => {});
      await waitFor(() => lockContents().length === 0, 'reset opens the lock');
      assert.deepEqual(seen, [false, 1], 'signed out first, unlocked after');
      assert.equal(config().privacyPinHash, '');
      await teamsLoaded();
      // Switching the account profile replaces the only window; Teamux must stay open.
      menuItem('Personal Account (Isolated)').click();
      await sleep(2500);
      await teamsLoaded();
      assert.ok(mainWin().getTitle());
      menuItem('Work / Default Profile').click();
      await sleep(500);
      await teamsLoaded();
    },
    async 'shared-on'() {
      await teamsLoaded();
      assert.ok(await hasCookie(session.defaultSession), 'normal mode saves the sign-in');
      const w = await openSettings();
      await saveSettings(w, { sharedPcMode: true, closeToTray: true });
      await sleep(500);
      await teamsLoaded();
      const ses = mainWin().webContents.session;
      assert.notEqual(ses, session.defaultSession);
      assert.equal(ses.isPersistent(), false, 'in-memory session');
      assert.equal(ses.storagePath, null);
      assert.ok(await hasCookie(ses));
      assert.equal(await hasCookie(session.defaultSession), false, 'the earlier saved sign-in is gone');
      await session.defaultSession.cookies.flushStore();
    },
    async 'shared-after'() {
      await teamsLoaded();
      assert.equal(mainWin().webContents.session.isPersistent(), false);
      assert.equal(await hasCookie(session.defaultSession), false);
      const closed = new Promise((r) => app.once('before-quit', r));
      mainWin().close();
      await closed; // closing the window really ends Teamux, although "keep in tray" was ticked
    }
  };

  app.whenReady().then(async () => {
    try {
      await phases[phase]();
      process.stdout.write(`PHASE OK ${phase}\n`, () => process.kill(process.pid, 'SIGKILL'));
    } catch (err) {
      console.error(err);
      process.stderr.write('', () => process.exit(1));
    }
  });
}

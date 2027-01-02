// scripts/check-cookie-encryption.js
// Proves on disk that the built Teamux encrypts cookies, including those saved by older versions.
// Stock Electron (no encryption, like Teamux 2.2) writes a profile; the built binary then runs the
// app's own upgrade code on it. No test value may remain readable in any file, and every cookie
// must still be there. Usage: node scripts/check-cookie-encryption.js <unpacked dir> <binary> [flags]

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const asar = require('@electron/asar');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

const TEST_APP = `
const { app, session, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const dir = process.env.COOKIE_TEST_DIR;
app.setPath('userData', path.join(dir, 'profile'));
const { reencryptCookies } = require('./cookie-upgrade');
const expirationDate = Math.floor(Date.now() / 1000) + 90000;
const list = async (c) => JSON.stringify((await c.get({})).map((x) => JSON.stringify(x)).sort());
app.whenReady().then(async () => {
  const ses = session.defaultSession;
  const before = path.join(dir, 'before.txt');
  if (process.env.COOKIE_TEST_STEP === 'write') {
    const L = 'https://login.microsoftonline.com';
    for (const c of [
      { url: L, name: 'ESTSAUTHPERSISTENT', domain: '.login.microsoftonline.com', httpOnly: true, sameSite: 'no_restriction' },
      { url: L, name: '__Host-x' },
      { url: L + '/common', name: 'p', path: '/common', sameSite: 'strict' },
      { url: 'https://teams.live.com', name: 'same', domain: '.live.com' },
      { url: 'https://teams.live.com', name: 'same' }
    ]) await ses.cookies.set({ secure: true, value: 'READABLE-SECRET', expirationDate, ...c });
    const w = new BrowserWindow({ show: false });
    await w.loadURL('about:blank');
    w.webContents.debugger.attach('1.3');
    await w.webContents.debugger.sendCommand('Storage.setCookies', { cookies: [{
      name: 'SPOIDCRL', value: 'READABLE-SECRET', url: 'https://x.sharepoint.com', secure: true, sameSite: 'None',
      expires: expirationDate, partitionKey: { topLevelSite: 'https://teams.cloud.microsoft', hasCrossSiteAncestor: true } }] });
    await ses.cookies.flushStore();
    fs.writeFileSync(before, await list(ses.cookies));
  } else {
    const result = await reencryptCookies(ses);
    const same = (await list(ses.cookies)) === fs.readFileSync(before, 'utf8');
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ ...result, same }));
  }
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
`;

function readableFiles(dir) {
  return fs.readdirSync(dir, { recursive: true })
    .map((f) => path.join(dir, f))
    .filter((f) => fs.statSync(f).isFile() && fs.readFileSync(f).includes('READABLE-SECRET'));
}

(async () => {
  const [unpacked, binary, ...flags] = process.argv.slice(2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teamux-cookies-'));
  try {
    const src = path.join(dir, 'app');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'package.json'), '{"name":"cookie-test","version":"1.0.0","main":"main.js"}');
    fs.writeFileSync(path.join(src, 'main.js'), TEST_APP);
    fs.copyFileSync(path.join(__dirname, '../src/main/cookie-upgrade.js'), path.join(src, 'cookie-upgrade.js'));

    // A copy of the built app with the test program inside. Only the archive check is switched off,
    // in the copy, because it (rightly) refuses a replaced app.asar on Windows.
    const built = path.join(dir, 'built');
    fs.cpSync(unpacked, built, { recursive: true });
    await asar.createPackage(src, path.join(built, 'resources', 'app.asar'));
    await flipFuses(path.join(built, binary), {
      version: FuseVersion.V1,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false
    });

    const run = (exe, args, step) => {
      const r = spawnSync(exe, [...args, ...flags], {
        env: { ...process.env, COOKIE_TEST_DIR: dir, COOKIE_TEST_STEP: step }, encoding: 'utf8', timeout: 90000
      });
      if (r.status !== 0) throw new Error(`Step "${step}" failed (${r.status}): ${r.stdout}\n${r.stderr}`);
    };
    const profile = path.join(dir, 'profile');

    run(require('electron'), [src], 'write');
    if (readableFiles(profile).length === 0) throw new Error('The test itself is broken: nothing readable was written.');
    console.log('ok   older version leaves the sign-in readable on disk (expected)');

    run(path.join(built, binary), [], 'upgrade');
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
    const left = readableFiles(profile);
    console.log(`${left.length ? 'BAD ' : 'ok  '} nothing readable after the upgrade ${left.join(' ')}`);
    console.log(`${result.same && result.dropped === 0 ? 'ok  ' : 'BAD '} all cookies kept ${JSON.stringify(result)}`);
    if (left.length || !result.same || result.dropped) throw new Error('COOKIE ENCRYPTION CHECK FAILED');
    console.log('COOKIE ENCRYPTION CHECK PASSED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
})().catch((err) => { console.error(err.message); process.exit(1); });

// test/privacy-lock.test.js - PIN rules, hashing and wrong-PIN delay (pure Node)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const { NEW_PIN_REGEX, MAX_LOCKOUT_MS, hashPin, verifyPinHash, lockoutDelayMs, remainingLockoutMs } = require('../src/main/pin');

test('PIN hashes verify, differ per salt and never contain the PIN', () => {
  const a = hashPin('483920');
  assert.notEqual(a, hashPin('483920'));
  assert.ok(!a.includes('483920'));
  assert.equal(verifyPinHash('483920', a), true);
  for (const bad of ['483921', '', null, '48392', 'abcdef', undefined]) assert.equal(verifyPinHash(bad, a), false);
  for (const hash of ['', ':', 'x:', ':aa', 'aa:', null, 'aa:zz']) assert.equal(verifyPinHash('483920', hash), false);
});

test('new PINs need 6 to 12 digits; 4-digit PINs from older versions still open', () => {
  assert.ok(!NEW_PIN_REGEX.test('1234') && NEW_PIN_REGEX.test('123456') && !NEW_PIN_REGEX.test('1234567890123'));
  assert.equal(verifyPinHash('1234', hashPin('1234')), true);
});

test('waiting time grows from the fifth mistake and stops at 15 minutes', () => {
  assert.deepEqual([1, 4, 5, 6, 7, 10, 500].map(lockoutDelayMs), [0, 0, 30000, 60000, 120000, 900000, 900000]);
});

test('a changed clock cannot lock someone out for longer than 15 minutes', () => {
  assert.equal(remainingLockoutMs(1e15, 0), MAX_LOCKOUT_MS);
  assert.equal(remainingLockoutMs(500, 1000), 0);
  assert.equal(remainingLockoutMs('junk', 0), 0);
});

// updater.js needs only app.getVersion() from Electron here.
const originalLoad = Module._load;
Module._load = function (name, ...rest) {
  return name === 'electron' ? { app: { getVersion: () => '2.3.0' } } : originalLoad.call(this, name, ...rest);
};
const { fetchJson, compareVersions } = require('../src/main/updater');
Module._load = originalLoad;

test('version comparison', () => {
  assert.equal(compareVersions('v2.3.1', '2.3.0'), 1);
  assert.equal(compareVersions('2.3.0', 'v2.3.0'), 0);
  assert.equal(compareVersions('2.10.0', '2.9.9'), 1);
  assert.equal(compareVersions('2.3.0-beta', '2.3.0'), -1);
});

test('update check stops reading an oversized, slow or failed answer', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') return res.end('{"tag_name":"v9"}');
    if (req.url === '/big') { res.write('"'); const t = setInterval(() => res.write('x'.repeat(65536)), 1); res.on('close', () => clearInterval(t)); return; }
    if (req.url === '/slow') return;
    res.writeHead(500); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const at = (path) => ({ host: '127.0.0.1', port: server.address().port, path });
  const opts = { get: http.get, timeoutMs: 400, maxBytes: 200000 };
  assert.deepEqual(await fetchJson(at('/ok'), opts), { tag_name: 'v9' });
  await assert.rejects(fetchJson(at('/big'), opts), /too large/);
  await assert.rejects(fetchJson(at('/slow'), opts), /Timed out/);
  await assert.rejects(fetchJson(at('/500'), opts), /HTTP 500/);
  server.closeAllConnections(); server.close();
});

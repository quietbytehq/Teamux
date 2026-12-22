const test = require('node:test');
const assert = require('node:assert');
const { isMicrosoftStoreBuild, isSelfUpdateEnabled } = require('../src/main/distribution');

test('Microsoft Store (AppX) build disables the self-updater', () => {
  const store = { platform: 'win32', windowsStore: true };
  assert.strictEqual(isMicrosoftStoreBuild(store), true);
  assert.strictEqual(isSelfUpdateEnabled(store), false);
});

test('msi/nsis/portable/zip Windows builds keep the self-updater', () => {
  for (const proc of [{ platform: 'win32' }, { platform: 'win32', windowsStore: false }, { platform: 'win32', windowsStore: undefined }]) {
    assert.strictEqual(isMicrosoftStoreBuild(proc), false);
    assert.strictEqual(isSelfUpdateEnabled(proc), true);
  }
});

test('Linux builds keep the self-updater even if windowsStore were set', () => {
  assert.strictEqual(isSelfUpdateEnabled({ platform: 'linux' }), true);
  assert.strictEqual(isSelfUpdateEnabled({ platform: 'linux', windowsStore: true }), true);
});

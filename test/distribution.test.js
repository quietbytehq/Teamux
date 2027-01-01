const test = require('node:test');
const assert = require('node:assert');
const { isMicrosoftStoreBuild, isSelfUpdateEnabled, getUpdateMethod } = require('../src/main/distribution');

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

test('snap builds leave updates to the Snap Store', () => {
  const snap = { platform: 'linux', env: { SNAP: '/snap/teamux/1', SNAP_NAME: 'teamux' } };
  assert.strictEqual(isSelfUpdateEnabled(snap), false);
  assert.strictEqual(getUpdateMethod(snap), 'store');
  // Started from a terminal that is itself a snap (for example VS Code): not our snap.
  assert.strictEqual(isSelfUpdateEnabled({ platform: 'linux', env: { SNAP: '/snap/code/1', SNAP_NAME: 'code' } }), true);
});

test('only the Setup installer and the AppImage install updates themselves', () => {
  const win = (env = {}) => ({ platform: 'win32', env, execPath: 'C:\\Program Files\\Teamux\\Teamux.exe' });
  const yes = { exists: (p) => p === 'C:\\Program Files\\Teamux\\Uninstall Teamux.exe' };
  const no = { exists: () => false };
  assert.strictEqual(getUpdateMethod(win(), yes), 'self');
  assert.strictEqual(getUpdateMethod(win(), no), 'manual', 'MSI or zip');
  assert.strictEqual(getUpdateMethod(win({ PORTABLE_EXECUTABLE_DIR: 'D:\\' }), yes), 'manual');
  assert.strictEqual(getUpdateMethod(Object.assign(win(), { windowsStore: true }), yes), 'store');
  assert.strictEqual(getUpdateMethod({ platform: 'linux', env: { APPIMAGE: '/x.AppImage' } }), 'self');
  assert.strictEqual(getUpdateMethod({ platform: 'linux', env: {} }), 'manual', 'deb, pacman, tar.gz');
  assert.strictEqual(getUpdateMethod({ platform: 'linux', env: { APPIMAGE: '/x' } }, { isPackaged: false }), 'manual');
});

test('screen sharing on Wayland does not ask twice', () => {
  const originalLoad = require('node:module')._load;
  require('node:module')._load = (name, ...rest) => (name === 'electron' ? {} : originalLoad(name, ...rest));
  const { alreadyChosenSource } = require('../src/main/media-handler');
  require('node:module')._load = originalLoad;
  const win = { id: 'window:5:0' };
  const way = { WAYLAND_DISPLAY: 'wayland-0' };
  assert.strictEqual(alreadyChosenSource([win], way, 'linux'), win, 'a window choice counts too');
  assert.strictEqual(alreadyChosenSource([win, { id: 'screen:0:0' }], way, 'linux'), null);
  assert.strictEqual(alreadyChosenSource([win], {}, 'linux'), null, 'X11 shows the Teamux picker');
  assert.strictEqual(alreadyChosenSource([win], way, 'win32'), null);
});

// src/main/privacy-lock.js
// Privacy Lock, owned entirely by the main process.
//  - The lock screen is a separate native view drawn over every Teamux window. It is not part of the
//    Teams page, so nothing on that page can remove, restyle or click through it.
//  - Keyboard input to the covered page is dropped while locked.
//  - With a PIN set, "locked" and the wrong-PIN count are saved, so quitting or killing Teamux does
//    not unlock it and does not reset the delay.

const { WebContentsView, BrowserWindow, app, ipcMain } = require('electron');
const path = require('path');
const { lockoutDelayMs, remainingLockoutMs } = require('./pin');

const LOCK_PAGE = path.join(__dirname, '../ui/lock/lock.html');

class PrivacyLock {
  constructor({ store, getWindows, onLocked, onUnlocked, onForgotPin }) {
    this.store = store;
    this.getWindows = getWindows;
    this.onLocked = onLocked || (() => {});
    this.onUnlocked = onUnlocked || (() => {});
    this.onForgotPin = onForgotPin || (async () => false);
    this.views = new Map(); // BrowserWindow -> { view, layout, focus }
    // On a shared PC the previous person's session is already gone, so there is nothing left to lock.
    this.locked = !store.isSharedPc() && store.hasPrivacyPin() && store.get('privacyLocked', false) === true;
    this.registerIpc();
  }

  isLocked() {
    return this.locked;
  }

  lock() {
    if (!this.locked) {
      this.locked = true;
      // Without a PIN this is only a quick curtain, so there is nothing to hold across a restart.
      this.store.set('privacyLocked', this.store.hasPrivacyPin());
      this.onLocked();
    }
    this.coverAll();
  }

  unlock() {
    if (!this.locked) return;
    this.locked = false;
    this.store.set('privacyLocked', false);
    for (const win of Array.from(this.views.keys())) this.uncover(win);
    this.onUnlocked();
  }

  // Ctrl+L: always locks; opens again on its own only when no PIN is set.
  toggle() {
    if (!this.locked) this.lock();
    else if (!this.store.hasPrivacyPin()) this.unlock();
  }

  coverAll() {
    for (const win of this.getWindows()) this.cover(win);
  }

  // Called for every window Teamux opens, including Teams meeting pop-outs.
  watch(win) {
    if (this.locked) this.cover(win);
  }

  cover(win) {
    if (!win || win.isDestroyed() || this.views.has(win)) return;
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../preload/lock-preload.js'),
        partition: 'teamux-lock', // in-memory and separate from the Teams session
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        devTools: !app.isPackaged
      }
    });
    view.setBackgroundColor('#101013');
    const layout = () => {
      if (win.isDestroyed()) return;
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    const focus = () => {
      if (!win.isDestroyed() && !view.webContents.isDestroyed()) view.webContents.focus();
    };
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => event.preventDefault());

    win.contentView.addChildView(view);
    layout();
    for (const name of ['resize', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen',
      'leave-html-full-screen', 'maximize', 'unmaximize', 'show', 'restore']) win.on(name, layout);
    win.on('focus', focus);
    win.webContents.on('focus', focus); // the page underneath can never keep the keyboard
    win.once('closed', () => this.views.delete(win));
    this.views.set(win, { view, layout, focus });
    view.webContents.loadFile(LOCK_PAGE).then(focus).catch((err) => {
      console.error('[Teamux] Lock screen failed to load (window stays covered):', err && err.message);
    });
  }

  uncover(win) {
    const entry = this.views.get(win);
    if (!entry) return;
    this.views.delete(win);
    if (!win.isDestroyed()) {
      for (const name of ['resize', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen',
        'leave-html-full-screen', 'maximize', 'unmaximize', 'show', 'restore']) win.removeListener(name, entry.layout);
      win.removeListener('focus', entry.focus);
      win.webContents.removeListener('focus', entry.focus);
      win.contentView.removeChildView(entry.view);
      win.webContents.focus();
    }
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  tryPin(rawPin, now = Date.now()) {
    if (!this.locked) return { ok: true, retryAfterMs: 0 };
    if (!this.store.hasPrivacyPin()) {
      this.unlock();
      return { ok: true, retryAfterMs: 0 };
    }
    const result = this.checkCurrentPin(rawPin, now);
    if (result.ok) this.unlock();
    return result;
  }

  // Shared by the lock screen and Settings, so neither gives extra guesses.
  checkCurrentPin(rawPin, now = Date.now()) {
    const waiting = remainingLockoutMs(this.store.get('pinLockoutUntil', 0), now);
    if (waiting > 0) return { ok: false, retryAfterMs: waiting };
    if (this.store.verifyPrivacyPin(rawPin)) {
      this.store.setLockState({ pinFailedAttempts: 0, pinLockoutUntil: 0 });
      return { ok: true, retryAfterMs: 0 };
    }
    const failed = (Number(this.store.get('pinFailedAttempts', 0)) || 0) + 1;
    const delay = lockoutDelayMs(failed);
    this.store.setLockState({ pinFailedAttempts: failed, pinLockoutUntil: delay ? now + delay : 0 });
    return { ok: false, retryAfterMs: delay };
  }

  isLockSender(event) {
    for (const { view } of this.views.values()) {
      if (!view.webContents.isDestroyed() && event.sender === view.webContents &&
        event.senderFrame && event.senderFrame.url.startsWith('file:')) return true;
    }
    return false;
  }

  registerIpc() {
    ipcMain.handle('lock-get-state', (event) => {
      if (!this.isLockSender(event)) return null;
      return {
        hasPin: this.store.hasPrivacyPin(),
        retryAfterMs: remainingLockoutMs(this.store.get('pinLockoutUntil', 0), Date.now())
      };
    });
    ipcMain.handle('lock-try-pin', (event, rawPin) => {
      if (!this.isLockSender(event)) return { ok: false, retryAfterMs: 0 };
      return this.tryPin(typeof rawPin === 'string' ? rawPin.slice(0, 32) : '');
    });
    ipcMain.handle('lock-forgot-pin', async (event) => {
      if (!this.isLockSender(event) || !this.locked) return false;
      let parent = null;
      for (const [win, { view }] of this.views) if (view.webContents === event.sender) parent = win;
      return this.onForgotPin(parent instanceof BrowserWindow ? parent : undefined);
    });
  }
}

module.exports = { PrivacyLock };

// src/main/tray.js
// Cross-platform System Tray integration for Teamux (Linux & Windows)

const { Tray, Menu, nativeImage, app } = require('electron');
const path = require('path');

let tray = null;
let currentUnread = 0;
let trayActions = {};

function createTray(mainWindow, openSettings, bringAllToFront, actions = {}) {
  trayActions = actions;
  const assetsDir = path.join(__dirname, '../../assets');
  const iconPath = path.join(assetsDir, 'tray-idle.png');

  try {
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon.isEmpty() ? iconPath : icon);
    tray.setToolTip('Teamux - Microsoft Teams');
  } catch (err) {
    console.error('[Teamux Tray] Failed to initialize system tray:', err && err.message ? err.message : err);
    tray = null;
    return null;
  }

  updateContextMenu(mainWindow, openSettings, bringAllToFront);

  tray.on('click', () => {
    if (typeof bringAllToFront === 'function') {
      bringAllToFront();
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
        mainWindow.hide();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });

  return tray;
}

function updateContextMenu(mainWindow, openSettings, bringAllToFront) {
  if (!tray) return;

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show Teamux (Bring All to Front)',
      click: () => {
        if (typeof bringAllToFront === 'function') {
          bringAllToFront();
        } else if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    {
      label: 'Hide to Tray',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.hide();
        }
      }
    },
    {
      label: 'Privacy Lock (Ctrl+L)',
      click: () => {
        if (typeof trayActions.togglePrivacyLock === 'function') {
          trayActions.togglePrivacyLock();
        }
      }
    },
    { type: 'separator' },
    {
      label: currentUnread > 0 ? `Unread Messages: ${currentUnread}` : 'No unread messages',
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Reload App',
      accelerator: 'CmdOrCtrl+R',
      click: () => {
        if (typeof trayActions.isLocked === 'function' && trayActions.isLocked()) return;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      }
    },
    {
      label: 'Settings & Preferences',
      click: () => {
        if (typeof trayActions.isLocked === 'function' && trayActions.isLocked()) return;
        if (typeof openSettings === 'function') {
          openSettings();
        }
      }
    },
    {
      label: 'Check for Updates...',
      click: () => {
        if (typeof trayActions.checkForUpdates === 'function') {
          trayActions.checkForUpdates();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit Teamux',
      accelerator: 'CmdOrCtrl+Q',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

function setTrayUnreadCount(count, mainWindow, openSettings, bringAllToFront) {
  currentUnread = count;
  if (!tray) return;

  const assetsDir = path.join(__dirname, '../../assets');
  const iconName = count > 0 ? 'tray-unread.png' : 'tray-idle.png';
  const iconPath = path.join(assetsDir, iconName);
  try {
    const icon = nativeImage.createFromPath(iconPath);
    tray.setImage(icon.isEmpty() ? iconPath : icon);
  } catch (_) {}

  const tip = count > 0
    ? `Teamux - ${count} unread notification${count > 1 ? 's' : ''}`
    : 'Teamux - Microsoft Teams';
  tray.setToolTip(tip);

  updateContextMenu(mainWindow, openSettings, bringAllToFront);
}

module.exports = {
  createTray,
  setTrayUnreadCount
};

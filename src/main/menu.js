// src/main/menu.js
// Application menu configuration for Teamux

const { app, Menu, BrowserWindow, shell, dialog } = require('electron');

// Written into the packaged package.json by the build (see .github/workflows), so two builds of the
// same version can be told apart.
const { buildCommit } = require('../../package.json');
const BUILD_LABEL = /^[0-9a-f]{7,40}$/.test(String(buildCommit || '')) ? ` (build ${buildCommit.slice(0, 7)})` : '';

function buildAppMenu(mainWindow, openSettings, windowActions = {}) {
  const {
    bringAllToFront,
    resetPosition,
    switchProfile,
    activeProfile = 'default',
    alwaysOnTop = false,
    isLocked,
    togglePrivacyLock,
    checkForUpdates
  } = windowActions;

  const locked = () => (typeof isLocked === 'function' ? Boolean(isLocked()) : false);
  const targetFocusedOrMain = () => {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && !focused.isDestroyed()) return focused;
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  };

  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Preferences / Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            if (!locked()) openSettings();
          }
        },
        {
          label: 'Switch Account Profile',
          submenu: [
            {
              label: 'Work / Default Profile',
              type: 'radio',
              checked: activeProfile === 'default',
              click: () => { if (!locked() && typeof switchProfile === 'function') switchProfile('default'); }
            },
            {
              label: 'Work Account 2 (Isolated)',
              type: 'radio',
              checked: activeProfile === 'work2',
              click: () => { if (!locked() && typeof switchProfile === 'function') switchProfile('work2'); }
            },
            {
              label: 'Personal Account (Isolated)',
              type: 'radio',
              checked: activeProfile === 'personal',
              click: () => { if (!locked() && typeof switchProfile === 'function') switchProfile('personal'); }
            }
          ]
        },
        {
          label: 'Hide to Tray',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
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
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (locked()) return;
            const win = targetFocusedOrMain();
            if (win) win.webContents.reload();
          }
        },
        {
          label: 'Force Reload',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => {
            if (locked()) return;
            const win = targetFocusedOrMain();
            if (win) win.webContents.reloadIgnoringCache();
          }
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ type: 'separator' },
        {
          label: 'Toggle Developer Tools',
          accelerator: process.platform === 'darwin' ? 'Alt+Command+I' : 'Ctrl+Shift+I',
          click: () => {
            if (locked()) return;
            const win = targetFocusedOrMain();
            if (win) win.webContents.toggleDevTools();
          }
        }])
      ]
    },
    {
      label: 'Window',
      submenu: [
        {
          label: 'Privacy Lock Screen',
          accelerator: 'CmdOrCtrl+L',
          click: () => {
            if (typeof togglePrivacyLock === 'function') togglePrivacyLock();
          }
        },
        { type: 'separator' },
        {
          label: 'Bring All Windows to Front',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => {
            if (typeof bringAllToFront === 'function') bringAllToFront();
          }
        },
        {
          label: 'Reset Window Position & Size',
          accelerator: 'CmdOrCtrl+Alt+R',
          click: () => {
            if (typeof resetPosition === 'function') resetPosition();
          }
        },
        { type: 'separator' },
        {
          label: 'Toggle Always on Top',
          type: 'checkbox',
          checked: Boolean(alwaysOnTop),
          click: (menuItem) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.setAlwaysOnTop(menuItem.checked);
            }
          }
        },
        { role: 'minimize' }
      ]
    },
    {
      label: 'Help',
      submenu: [
        ...(typeof checkForUpdates === 'function' ? [
          {
            label: 'Check for Updates...',
            click: () => checkForUpdates()
          },
          { type: 'separator' }
        ] : []),
        {
          label: 'QuietByte GitHub Repository',
          click: async () => {
            await shell.openExternal('https://github.com/quietbytehq/teamux');
          }
        },
        {
          label: 'Report an Issue',
          click: async () => {
            await shell.openExternal('https://github.com/quietbytehq/teamux/issues');
          }
        },
        { type: 'separator' },
        {
          label: 'About Teamux',
          click: () => {
            const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
            dialog.showMessageBox(parentWin, {
              type: 'info',
              title: 'About Teamux',
              message: `Teamux v${app.getVersion()}${BUILD_LABEL} — Microsoft Teams for Linux & Windows`,
              detail: 'Developed by QuietByte (https://quietbytehq.uk)\nFeatures: Adaptive Network Guardian, Studio Camera, Themes, Low-Hardware Mode, and Hardened Isolation.\n\nUnofficial client. Not affiliated with Microsoft Corporation.'
            });
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

module.exports = { buildAppMenu };

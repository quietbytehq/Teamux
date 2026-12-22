// src/main/index.js
// Main process entry point for Teamux v2.2.2

const { app, BrowserWindow, session, ipcMain, shell, screen, dialog } = require('electron');
const path = require('path');
const https = require('https');
const { SettingsStore } = require('./store');
const { configureAppFlags } = require('./flags');
const { setupUserAgent } = require('./user-agent');
const { setupMediaHandlers, isTrustedOrigin } = require('./media-handler');
const { isFrameUrlAllowedForSubframe, isTeamsAppOrigin } = require('./security-policy');
const { createTray, setTrayUnreadCount } = require('./tray');
const { buildAppMenu } = require('./menu');
const { isSelfUpdateEnabled } = require('./distribution');
const { createCanaryLogger } = require('./canary');

// 1. Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// Register default protocol handler for msteams
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('msteams', process.execPath, [path.resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient('msteams');
}

// 2. Initialize Persistent Store
const store = new SettingsStore();

// 3. Configure Chromium & Linux / Wayland / PipeWire / Low-Hardware Flags
configureAppFlags(store);

let mainWindow = null;
let settingsWindow = null;
let browsePopoutWindow = null;
let pendingPopoutTarget = null;
let isPrivacyLocked = false;
let failedPinAttempts = 0;
let pinLockoutUntil = 0;

const allActiveWindows = new Set();
const configuredSessions = new Set();
const activeCallFramesByWc = new Map();
app.isQuitting = false;

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
const ALLOWED_PROFILES = new Set(['default', 'work2', 'personal']);
const ALLOWED_BANDWIDTH_MODES = new Set(['auto', '720p', '480p', '360p', 'audio-only']);

function openSafeExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return;
  try {
    const parsed = new URL(rawUrl);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      console.warn(`[Teamux Security] Blocked unsafe external protocol: ${parsed.protocol}`);
      return;
    }
    shell.openExternal(parsed.toString());
  } catch (_) {
    console.warn('[Teamux Security] Blocked malformed external URL.');
  }
}

function resolveSafeTeamsLaunchUrl(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const trimmed = arg.trim();
    if (/^msteams:/i.test(trimmed)) {
      try {
        const rest = trimmed.replace(/^msteams:\/{0,2}/i, '');
        let candidate = '';
        if (/^(teams\.cloud\.microsoft|teams\.microsoft\.com|teams\.live\.com)\//i.test(rest)) {
          candidate = `https://${rest}`;
        } else {
          const cleanPath = rest.replace(/^\/+/, '');
          candidate = `https://teams.cloud.microsoft/${cleanPath}`;
        }
        if (isTeamsAppOrigin(candidate)) return candidate;
      } catch (_) {}
    } else if (/^https:\/\//i.test(trimmed) && isTeamsAppOrigin(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

function getProfilePartition(profileKey) {
  const safeKey = ALLOWED_PROFILES.has(profileKey) ? profileKey : 'default';
  if (safeKey === 'default') return undefined; // defaultSession preserves existing logins on upgrade
  return `persist:teamux_${safeKey}`;
}

function ensureSessionConfigured(targetSession) {
  if (!targetSession || configuredSessions.has(targetSession)) return;
  configuredSessions.add(targetSession);
  setupUserAgent(targetSession);
  setupMediaHandlers(targetSession, () => mainWindow);
}

function isAuthorizedTeamsSender(event) {
  try {
    const wc = event && event.sender;
    if (!wc || wc.isDestroyed()) return false;
    const win = BrowserWindow.fromWebContents(wc);
    if (!win || !allActiveWindows.has(win)) return false;
    if (win === settingsWindow) return false;
    const frameUrl = (event.senderFrame && event.senderFrame.url) || '';
    const topUrl = wc.getURL() || '';
    if (frameUrl && frameUrl !== 'about:blank') {
      return isTrustedOrigin(frameUrl);
    }
    return isTrustedOrigin(topUrl);
  } catch (_) {
    return false;
  }
}

function isAuthorizedSettingsSender(event) {
  try {
    if (!settingsWindow || settingsWindow.isDestroyed()) return false;
    return BrowserWindow.fromWebContents(event.sender) === settingsWindow;
  } catch (_) {
    return false;
  }
}

// Clamp and validate window bounds so the window never goes off-screen
function sanitizeWindowBounds(bounds) {
  const primaryDisplay = screen.getPrimaryDisplay();
  const workArea = primaryDisplay ? primaryDisplay.workArea : { x: 0, y: 0, width: 1920, height: 1080 };

  const defaultWidth = 1280;
  const defaultHeight = 820;

  if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
    const width = Math.round(Math.min(defaultWidth, workArea.width));
    const height = Math.round(Math.min(defaultHeight, workArea.height));
    return {
      width,
      height,
      x: Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2)),
      y: Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2))
    };
  }

  // screen.getDisplayMatching strictly requires a full { x, y, width, height } integer Rectangle;
  // defaults.windowBounds omits x/y on first run, so normalize before calling it.
  const rectForDisplay = {
    x: Number.isFinite(bounds.x) ? Math.round(bounds.x) : Math.round(workArea.x),
    y: Number.isFinite(bounds.y) ? Math.round(bounds.y) : Math.round(workArea.y),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height))
  };

  let targetDisplay = primaryDisplay;
  try {
    targetDisplay = screen.getDisplayMatching(rectForDisplay) || primaryDisplay;
  } catch (_) {}
  const area = (targetDisplay && targetDisplay.workArea) || workArea;

  const minW = Math.min(800, area.width);
  const minH = Math.min(560, area.height);
  const width = Math.round(Math.max(minW, Math.min(rectForDisplay.width, area.width)));
  const height = Math.round(Math.max(minH, Math.min(rectForDisplay.height, area.height)));

  let x = Number.isFinite(bounds.x) ? Math.round(bounds.x) : NaN;
  let y = Number.isFinite(bounds.y) ? Math.round(bounds.y) : NaN;

  if (!Number.isFinite(x) || x < area.x || x + 300 > area.x + area.width) {
    x = Math.round(area.x + Math.max(0, (area.width - width) / 2));
  }
  if (!Number.isFinite(y) || y < area.y || y + 60 > area.y + area.height) {
    y = Math.round(area.y + Math.max(0, (area.height - height) / 2));
  }

  return { x, y, width, height };
}

function bringAllTeamuxWindowsToFront() {
  // Focus browse pop-outs first, then mainWindow, then any Teams-spawned meeting pop-out LAST
  allActiveWindows.forEach((win) => {
    if (win && !win.isDestroyed() && win._isBrowsePopout) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
    }
  });
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    if (typeof mainWindow.moveTop === 'function') mainWindow.moveTop();
    mainWindow.focus();
  }
  allActiveWindows.forEach((win) => {
    if (win && !win.isDestroyed() && win !== mainWindow && !win._isBrowsePopout) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      if (typeof win.moveTop === 'function') win.moveTop();
      win.focus();
    }
  });
}

function resetMainWindowPosition() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const primary = screen.getPrimaryDisplay();
  const area = primary ? primary.workArea : { x: 0, y: 0, width: 1920, height: 1080 };
  const targetWidth = Math.min(1280, area.width);
  const targetHeight = Math.min(820, area.height);

  mainWindow.setSize(targetWidth, targetHeight);
  mainWindow.center();
  mainWindow.show();
  mainWindow.focus();

  store.set('windowBounds', mainWindow.getBounds());
  store.set('isMaximized', false);
}

function broadcastPrivacyLockState() {
  const payload = {
    locked: isPrivacyLocked,
    hasPin: store.hasPrivacyPin()
  };
  allActiveWindows.forEach((win) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('privacy-lock-state', payload);
    }
  });
}

function setPrivacyLock(locked) {
  isPrivacyLocked = Boolean(locked);
  if (isPrivacyLocked && settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.close();
  }
  broadcastPrivacyLockState();
}

function triggerPrivacyLock() {
  if (!isPrivacyLocked) {
    setPrivacyLock(true);
    return;
  }
  // Never unlock via Ctrl+L shortcut if a 4-digit PIN is configured
  if (!store.hasPrivacyPin()) {
    setPrivacyLock(false);
  }
}

function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '');
  const [corePart, prePart] = clean.split('-', 2);
  const nums = corePart.split('.').map((n) => {
    const parsed = parseInt(n, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  });
  return {
    major: nums[0] || 0,
    minor: nums[1] || 0,
    patch: nums[2] || 0,
    pre: prePart || ''
  };
}

function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] > pb[key]) return 1;
    if (pa[key] < pb[key]) return -1;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre > pb.pre ? 1 : -1;
}

function showSafeMessageBox(options) {
  const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  return parentWin ? dialog.showMessageBox(parentWin, options) : dialog.showMessageBox(options);
}

function checkForUpdates(silent = false) {
  const currentVersion = app.getVersion();
  // Microsoft Store (AppX/MSIX) builds are updated by the Store, never by Teamux itself.
  if (!isSelfUpdateEnabled()) {
    if (!silent) {
      showSafeMessageBox({
        type: 'info',
        title: 'Teamux Updates',
        message: `You are running Teamux v${currentVersion} from the Microsoft Store.`,
        detail: 'Updates for this version are installed automatically by the Microsoft Store.'
      });
    }
    return;
  }
  const options = {
    hostname: 'api.github.com',
    path: '/repos/quietbytehq/Teamux/releases/latest',
    headers: { 'User-Agent': `Teamux/${currentVersion}` },
    timeout: 7000
  };

  const req = https.get(options, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => {
      try {
        const data = JSON.parse(body);
        const latestTag = data && data.tag_name;
        if (!latestTag) {
          if (!silent) {
            showSafeMessageBox({
              type: 'info',
              title: 'Teamux Updates',
              message: `You are running Teamux v${currentVersion}. Could not read latest release tag.`
            });
          }
          return;
        }
        const cmp = compareVersions(latestTag, currentVersion);
        if (cmp > 0) {
          showSafeMessageBox({
            type: 'info',
            title: 'Teamux Update Available',
            message: `A new version of Teamux (${latestTag}) is available!`,
            detail: `You are currently running v${currentVersion}. Open the GitHub Releases page to download the latest Windows, Linux, or Snap build.`,
            buttons: ['Download Update', 'Later'],
            defaultId: 0,
            cancelId: 1
          }).then(({ response }) => {
            if (response === 0) {
              const targetUrl = typeof data.html_url === 'string' && data.html_url.startsWith('https://github.com/quietbytehq/')
                ? data.html_url
                : 'https://github.com/quietbytehq/Teamux/releases/latest';
              openSafeExternalUrl(targetUrl);
            }
          }).catch(() => {});
        } else if (!silent) {
          showSafeMessageBox({
            type: 'info',
            title: 'Teamux Up to Date',
            message: `You are on the latest version (v${currentVersion}).`
          });
        }
      } catch (_) {
        if (!silent) {
          showSafeMessageBox({
            type: 'warning',
            title: 'Update Check Failed',
            message: 'Unable to check for updates right now. Please check your internet connection.'
          });
        }
      }
    });
  });

  req.on('error', () => {
    if (!silent) {
      showSafeMessageBox({
        type: 'warning',
        title: 'Update Check Failed',
        message: 'Unable to reach GitHub Releases. Please verify your internet connection.'
      });
    }
  });
  req.on('timeout', () => { req.destroy(); });
}

function attachNavigationSecurity(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return { action: 'allow' };
    }
    if (!isTrustedOrigin(url)) {
      openSafeExternalUrl(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (url !== 'about:blank' && !isTrustedOrigin(url)) {
      event.preventDefault();
      openSafeExternalUrl(url);
    }
  });

  // Restrict subframes against navigating to arbitrary external or executable schemes
  win.webContents.on('will-frame-navigate', (event) => {
    const url = event.url || '';
    if (isFrameUrlAllowedForSubframe(url)) {
      return;
    }
    event.preventDefault();
    console.warn(`[Teamux Security] Blocked untrusted subframe navigation: ${url.slice(0, 120)}`);
  });

  // Never allow <webview> tags inside Teams renderers
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    console.warn('[Teamux Security] Blocked unauthorized webview attachment.');
  });

  // Prevent bypassing Privacy Lock via reload or DevTools shortcuts
  win.webContents.on('before-input-event', (event, input) => {
    if (!isPrivacyLocked) return;
    const mod = input.control || input.meta;
    const key = String(input.key || '').toLowerCase();
    const isReloadKey = key === 'f5' || (mod && key === 'r');
    const isDevToolsKey = key === 'f12' || (mod && input.shift && (key === 'i' || key === 'j' || key === 'c'));
    if (isReloadKey || isDevToolsKey) {
      event.preventDefault();
    }
  });
}

const LOAD_ERROR_PAGE_PATH = path.join(__dirname, '../ui/error/load-error.html');

function attachLoadErrorRecovery(win, fallbackUrl = 'https://teams.cloud.microsoft/') {
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isPrivacyLocked) return;
    if (typeof validatedURL === 'string' && validatedURL.startsWith('file://')) return;
    console.error(`[Teamux] Main frame failed to load (${errorCode}: ${errorDescription}): ${validatedURL}`);
    if (win.isDestroyed()) return;
    const safeRetryUrl = isTrustedOrigin(validatedURL)
      ? validatedURL
      : (isTrustedOrigin(fallbackUrl) ? fallbackUrl : 'https://teams.cloud.microsoft/');
    win.loadFile(LOAD_ERROR_PAGE_PATH, {
      query: {
        url: safeRetryUrl,
        code: String(errorCode),
        desc: String(errorDescription || 'Network connection failed')
      }
    }).catch((err) => {
      console.error('[Teamux] Failed to load recovery page:', err);
    });
  });
}

function registerChildWindow(childWindow, iconPath) {
  childWindow.setIcon(iconPath);
  childWindow.setMinimumSize(640, 480);
  allActiveWindows.add(childWindow);
  attachNavigationSecurity(childWindow);
  attachLoadErrorRecovery(childWindow);

  childWindow.webContents.on('did-create-window', (nestedChild) => {
    registerChildWindow(nestedChild, iconPath);
  });

  childWindow.on('closed', () => {
    allActiveWindows.delete(childWindow);
  });
}

async function createMainWindow(initialDeepLinkUrl = null) {
  const rawBounds = store.get('windowBounds', { width: 1280, height: 820 });
  const bounds = sanitizeWindowBounds(rawBounds);
  const isMaximized = store.get('isMaximized', false);
  const startMinimized = store.get('startMinimized', false);
  const lowHardwareMode = store.get('lowHardwareMode', false);
  const activeProfile = store.get('activeProfile', 'default');
  const partition = getProfilePartition(activeProfile);
  const targetSession = partition ? session.fromPartition(partition) : session.defaultSession;
  ensureSessionConfigured(targetSession);

  const iconPath = path.join(__dirname, '../../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

  mainWindow = new BrowserWindow({
    title: `Teamux - Microsoft Teams${activeProfile !== 'default' ? ` (${activeProfile})` : ''}`,
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 800,
    minHeight: 560,
    show: !startMinimized,
    icon: iconPath,
    backgroundColor: '#1b1b1e',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/teams-preload.js'),
      partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: !lowHardwareMode,
      backgroundThrottling: true // Dynamically disabled while in an active call
    }
  });

  allActiveWindows.add(mainWindow);

  if (isMaximized && !startMinimized) {
    mainWindow.maximize();
  }

  const saveBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isMaximized() && !mainWindow.isMinimized()) {
      const current = mainWindow.getBounds();
      store.set('windowBounds', sanitizeWindowBounds(current));
    }
    store.set('isMaximized', mainWindow.isMaximized());
  };

  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);

  let lastCloseAttempt = 0;

  mainWindow.on('close', (event) => {
    if (app.isQuitting) return;

    const now = Date.now();
    if (now - lastCloseAttempt < 2500) {
      console.log('[Teamux] Double-close detected: exiting application cleanly.');
      app.isQuitting = true;
      app.quit();
      return;
    }
    lastCloseAttempt = now;

    const closeToTray = store.get('closeToTray', false);
    if (closeToTray) {
      event.preventDefault();
      mainWindow.hide();
      return false;
    }
    saveBounds();
  });

  mainWindow.on('minimize', (event) => {
    if (store.get('minimizeToTray', false)) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('unresponsive', () => {
    console.warn('[Teamux] Window became unresponsive.');
    showSafeMessageBox({
      type: 'warning',
      title: 'Teamux Unresponsive',
      message: 'Microsoft Teams is not responding. Would you like to reload or exit?',
      buttons: ['Wait', 'Reload Teams', 'Exit Teamux'],
      defaultId: 1,
      cancelId: 0
    }).then(({ response }) => {
      if (response === 1 && mainWindow && !mainWindow.isDestroyed() && !isPrivacyLocked) {
        mainWindow.reload();
      } else if (response === 2) {
        app.isQuitting = true;
        app.exit(0);
      }
    }).catch(() => {});
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Teamux] Renderer crashed or exited unexpectedly:', details.reason, 'code:', details.exitCode);
    if (details.reason !== 'clean-exit' && !app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      console.log('[Teamux] Recovering renderer: reloading Teams...');
      mainWindow.reload();
    }
  });

  mainWindow.on('closed', () => {
    allActiveWindows.delete(mainWindow);
    mainWindow = null;
  });

  attachNavigationSecurity(mainWindow);

  mainWindow.webContents.on('did-create-window', (childWindow) => {
    registerChildWindow(childWindow, iconPath);
  });

  const teamsUrl = initialDeepLinkUrl || store.get('teamsUrl', 'https://teams.cloud.microsoft/');
  const safeTeamsUrl = isTeamsAppOrigin(teamsUrl) ? teamsUrl : 'https://teams.cloud.microsoft/';
  attachLoadErrorRecovery(mainWindow, safeTeamsUrl);
  console.log(`[Teamux] Loading Microsoft Teams (${activeProfile}) from: ${safeTeamsUrl}`);
  mainWindow.loadURL(safeTeamsUrl);

  return mainWindow;
}

async function switchAccountProfile(profileKey) {
  if (isPrivacyLocked) return;
  const safeKey = ALLOWED_PROFILES.has(profileKey) ? profileKey : 'default';
  if (store.get('activeProfile', 'default') === safeKey) return;
  store.set('activeProfile', safeKey);

  // Close stale profile windows (pop-outs and settings) cleanly before switching
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.destroy();
    settingsWindow = null;
  }
  if (browsePopoutWindow && !browsePopoutWindow.isDestroyed()) {
    allActiveWindows.delete(browsePopoutWindow);
    browsePopoutWindow.destroy();
    browsePopoutWindow = null;
    pendingPopoutTarget = null;
  }

  const oldWin = mainWindow;
  const wasAlwaysOnTop = Boolean(oldWin && !oldWin.isDestroyed() && oldWin.isAlwaysOnTop());
  mainWindow = null;
  if (oldWin && !oldWin.isDestroyed()) {
    oldWin.destroy();
  }
  await createMainWindow();
  if (wasAlwaysOnTop && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(true);
  }
  rebuildAppMenus();
}

function openSettingsDialog() {
  if (isPrivacyLocked) return;
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const display = screen.getPrimaryDisplay();
  const workArea = display ? display.workArea : { width: 1280, height: 800 };
  const targetWidth = Math.min(620, Math.max(520, workArea.width - 40));
  const targetHeight = Math.min(700, Math.max(480, workArea.height - 40));

  settingsWindow = new BrowserWindow({
    title: 'Teamux Preferences',
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
    modal: true,
    width: targetWidth,
    height: targetHeight,
    minWidth: 520,
    minHeight: 480,
    resizable: true,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#18181b',
    webPreferences: {
      preload: path.join(__dirname, '../preload/settings-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });

  settingsWindow.loadFile(path.join(__dirname, '../ui/settings/settings.html'));

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function rebuildAppMenus() {
  const alwaysOnTop = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isAlwaysOnTop());
  buildAppMenu(mainWindow, openSettingsDialog, {
    bringAllToFront: bringAllTeamuxWindowsToFront,
    resetPosition: resetMainWindowPosition,
    switchProfile: switchAccountProfile,
    activeProfile: store.get('activeProfile', 'default'),
    alwaysOnTop,
    isLocked: () => isPrivacyLocked,
    togglePrivacyLock: triggerPrivacyLock,
    checkForUpdates: isSelfUpdateEnabled() ? () => checkForUpdates(false) : null
  });
}

app.on('second-instance', (_event, argv) => {
  const deepLink = resolveSafeTeamsLaunchUrl(argv);
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady()) {
      createMainWindow(deepLink).catch((err) => {
        console.error('[Teamux] Failed to recreate window on second-instance:', err);
      });
    }
    return;
  }
  if (deepLink && !isPrivacyLocked) {
    mainWindow.loadURL(deepLink);
  }
  bringAllTeamuxWindowsToFront();
});

app.on('open-url', (event, rawUrl) => {
  event.preventDefault();
  const deepLink = resolveSafeTeamsLaunchUrl([rawUrl]);
  if (deepLink && mainWindow && !mainWindow.isDestroyed() && !isPrivacyLocked) {
    mainWindow.loadURL(deepLink);
  }
  bringAllTeamuxWindowsToFront();
});

app.whenReady().then(async () => {
  try {
    const initialDeepLink = resolveSafeTeamsLaunchUrl(process.argv);
    await createMainWindow(initialDeepLink);
    createTray(mainWindow, openSettingsDialog, bringAllTeamuxWindowsToFront, {
      isLocked: () => isPrivacyLocked,
      togglePrivacyLock: triggerPrivacyLock,
      checkForUpdates: isSelfUpdateEnabled() ? () => checkForUpdates(false) : null
    });
    rebuildAppMenus();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow().catch((err) => {
          console.error('[Teamux] Failed to recreate window on activate:', err);
        });
      } else {
        bringAllTeamuxWindowsToFront();
      }
    });
  } catch (err) {
    console.error('[Teamux] Fatal startup error:', err);
    try {
      dialog.showErrorBox('Teamux Startup Error', `Teamux failed to start:\n\n${err && err.message ? err.message : String(err)}`);
    } catch (_) {}
    app.exit(1);
  }
});

let quitTimeout = null;

app.on('before-quit', () => {
  app.isQuitting = true;
  if (!quitTimeout) {
    quitTimeout = setTimeout(() => {
      console.log('[Teamux] Forced termination on quit timeout.');
      process.exit(0);
    }, 1500);
    if (quitTimeout.unref) quitTimeout.unref();
  }
});

app.on('will-quit', () => {
  app.isQuitting = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !store.get('closeToTray', false)) {
    app.quit();
  }
});

const handleTermination = () => {
  if (app.isQuitting) return;
  app.isQuitting = true;
  try {
    BrowserWindow.getAllWindows().forEach((w) => {
      try { if (!w.isDestroyed()) w.destroy(); } catch (_) {}
    });
    app.quit();
  } finally {
    setTimeout(() => process.exit(0), 400).unref();
  }
};

process.on('SIGINT', handleTermination);
process.on('SIGTERM', handleTermination);

// IPC: Selector canary from the Teams preload (sender validated, known ids only, logged once per session)
const reportSelectorCanary = createCanaryLogger();
ipcMain.on('selector-canary', (event, featureId) => {
  if (!isAuthorizedTeamsSender(event)) return;
  reportSelectorCanary(featureId);
});

// IPC: Unread badge update from preload (sender & value validated)
ipcMain.on('unread-badge-update', (event, rawCount) => {
  if (!isAuthorizedTeamsSender(event)) return;
  const count = Number.isInteger(rawCount) && rawCount >= 0 ? Math.min(rawCount, 9999) : 0;
  if (store.get('enableUnreadBadges', true)) {
    if (app.setBadgeCount) {
      app.setBadgeCount(count);
    }
    setTrayUnreadCount(count, mainWindow, openSettingsDialog, bringAllTeamuxWindowsToFront);
  }
});

function sanitizePopoutTarget(rawTarget) {
  if (!rawTarget || typeof rawTarget !== 'object') return null;
  const cleanStr = (val) => (typeof val === 'string' ? val.trim().slice(0, 80) : '');
  const label = cleanStr(rawTarget.label);
  const dataTid = cleanStr(rawTarget.dataTid);
  const ariaLabel = cleanStr(rawTarget.ariaLabel);
  if (!label && !dataTid && !ariaLabel) return null;
  return { label, dataTid, ariaLabel };
}

// IPC: Open or reuse a separate browse window (for Calendar/Teams/Chat during an active call)
ipcMain.on('open-popout-view', (event, rawTarget) => {
  if (!isAuthorizedTeamsSender(event) || isPrivacyLocked) return;
  const target = sanitizePopoutTarget(rawTarget);
  pendingPopoutTarget = target;

  const activeProfile = store.get('activeProfile', 'default');

  if (browsePopoutWindow && !browsePopoutWindow.isDestroyed()) {
    if (browsePopoutWindow._profileKey !== activeProfile) {
      allActiveWindows.delete(browsePopoutWindow);
      browsePopoutWindow.destroy();
      browsePopoutWindow = null;
    } else {
      if (browsePopoutWindow.isMinimized()) browsePopoutWindow.restore();
      if (!browsePopoutWindow.isVisible()) browsePopoutWindow.show();
      if (typeof browsePopoutWindow.moveTop === 'function') browsePopoutWindow.moveTop();
      browsePopoutWindow.focus();
      if (target) {
        browsePopoutWindow.webContents.send('popout-navigate-target', target);
      }
      return;
    }
  }

  const partition = getProfilePartition(activeProfile);
  const targetSession = partition ? session.fromPartition(partition) : session.defaultSession;
  ensureSessionConfigured(targetSession);

  const iconPath = path.join(__dirname, '../../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const teamsUrl = store.get('teamsUrl', 'https://teams.cloud.microsoft/');
  const safeTeamsUrl = isTeamsAppOrigin(teamsUrl) ? teamsUrl : 'https://teams.cloud.microsoft/';

  browsePopoutWindow = new BrowserWindow({
    title: target && target.label ? `Teamux - ${target.label}` : 'Teamux - Calendar & Teams',
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    icon: iconPath,
    backgroundColor: '#1b1b1e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/teams-preload.js'),
      partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: !store.get('lowHardwareMode', false),
      backgroundThrottling: false
    }
  });

  browsePopoutWindow._isBrowsePopout = true;
  browsePopoutWindow._profileKey = activeProfile;
  allActiveWindows.add(browsePopoutWindow);
  attachNavigationSecurity(browsePopoutWindow);
  attachLoadErrorRecovery(browsePopoutWindow, safeTeamsUrl);

  browsePopoutWindow.webContents.on('did-create-window', (childWindow) => {
    registerChildWindow(childWindow, iconPath);
  });

  const currentPop = browsePopoutWindow;
  currentPop.on('closed', () => {
    allActiveWindows.delete(currentPop);
    if (browsePopoutWindow === currentPop) {
      browsePopoutWindow = null;
      pendingPopoutTarget = null;
    }
  });
  currentPop.loadURL(safeTeamsUrl);
});

ipcMain.handle('get-window-role', (event) => {
  if (!isAuthorizedTeamsSender(event)) return { isBrowsePopout: false, target: null };
  const win = BrowserWindow.fromWebContents(event.sender);
  const isBrowsePopout = Boolean(win && win._isBrowsePopout);
  return {
    isBrowsePopout,
    target: isBrowsePopout ? pendingPopoutTarget : null
  };
});

ipcMain.on('popout-target-applied', (event) => {
  if (!isAuthorizedTeamsSender(event)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && win._isBrowsePopout) {
    pendingPopoutTarget = null;
  }
});

// IPC: Bring all windows to front
ipcMain.on('bring-all-to-front', (event) => {
  if (!isAuthorizedTeamsSender(event) || isPrivacyLocked) return;
  bringAllTeamuxWindowsToFront();
});

// IPC: Forward studio open request from child/calling frames to top frame safely
ipcMain.on('show-studio-request', (event) => {
  if (!isAuthorizedTeamsSender(event) || isPrivacyLocked) return;
  const wc = event.sender;
  if (wc && !wc.isDestroyed()) {
    wc.send('show-studio');
  }
});

// IPC: Dynamic backgroundThrottling and cross-frame active call sync
ipcMain.on('call-state-changed', (event, isActive) => {
  if (!isAuthorizedTeamsSender(event)) return;
  const wc = event.sender;
  if (!wc || wc.isDestroyed()) return;

  const wcId = wc.id;
  const frameKey = String(
    event.senderFrame && typeof event.senderFrame.frameTreeNodeId !== 'undefined'
      ? event.senderFrame.frameTreeNodeId
      : (typeof event.frameId !== 'undefined' ? event.frameId : 0)
  );

  let frameSet = activeCallFramesByWc.get(wcId);
  if (!frameSet) {
    frameSet = new Set();
    activeCallFramesByWc.set(wcId, frameSet);
    wc.once('destroyed', () => activeCallFramesByWc.delete(wcId));
  }

  if (Boolean(isActive)) {
    frameSet.add(frameKey);
  } else {
    frameSet.delete(frameKey);
  }

  const hasActiveCall = frameSet.size > 0;
  wc.setBackgroundThrottling(!hasActiveCall);
  wc.send('call-state-sync', hasActiveCall);
});

// IPC: Privacy Lock PIN verification in main process (never sends PIN to renderer)
ipcMain.handle('verify-privacy-pin', (event, rawPin) => {
  if (!isAuthorizedTeamsSender(event)) return { ok: false, retryAfterMs: 0 };

  if (!isPrivacyLocked) return { ok: true };

  if (!store.hasPrivacyPin()) {
    setPrivacyLock(false);
    return { ok: true };
  }

  const now = Date.now();
  if (now < pinLockoutUntil) {
    return { ok: false, retryAfterMs: pinLockoutUntil - now };
  }

  if (store.verifyPrivacyPin(rawPin)) {
    failedPinAttempts = 0;
    pinLockoutUntil = 0;
    setPrivacyLock(false);
    return { ok: true };
  }

  failedPinAttempts++;
  const delayMs = failedPinAttempts >= 5 ? Math.min(30000, 1000 * Math.pow(2, failedPinAttempts - 5)) : 250;
  pinLockoutUntil = now + delayMs;
  return { ok: false, retryAfterMs: delayMs };
});

// IPC: Persist Studio, Theme & Network settings in SettingsStore cleanly
ipcMain.handle('save-studio-settings', (event, partialStudio) => {
  if (!isAuthorizedTeamsSender(event)) return null;
  const updated = store.updateStudio(partialStudio);
  allActiveWindows.forEach((win) => {
    if (win && !win.isDestroyed() && win.webContents.id !== event.sender.id) {
      win.webContents.send('studio-config-updated', updated);
    }
  });
  return updated;
});

// IPC: Reset window position
ipcMain.on('reset-window-position', (event) => {
  if (!isAuthorizedTeamsSender(event) || isPrivacyLocked) return;
  resetMainWindowPosition();
});

// IPC: Runtime config for preload/page-hook (NEVER sends plaintext PIN or hash)
ipcMain.handle('get-runtime-config', (event) => {
  if (!isAuthorizedTeamsSender(event)) return null;
  return {
    lowHardwareMode: !!store.get('lowHardwareMode', false),
    adaptiveNetworkGuardian: store.get('adaptiveNetworkGuardian', true) !== false,
    bandwidthMode: store.get('bandwidthMode', 'auto'),
    hasPrivacyPin: store.hasPrivacyPin(),
    isPrivacyLocked,
    loudRingAlert: !!store.get('loudRingAlert', false),
    activeProfile: store.get('activeProfile', 'default'),
    studio: store.getStudio()
  };
});

// IPC: Check for updates from Settings
ipcMain.handle('check-for-updates', (event) => {
  if (!isAuthorizedSettingsSender(event)) return false;
  checkForUpdates(false);
  return true;
});

// IPC: Settings management (validated, strips PIN hash, only accessible from settingsWindow)
ipcMain.handle('get-settings', (event) => {
  if (!isAuthorizedSettingsSender(event)) return null;
  const safe = store.getSafeAll();
  safe.appVersion = app.getVersion();
  return safe;
});

ipcMain.handle('save-settings', async (event, newSettings) => {
  if (!isAuthorizedSettingsSender(event)) return false;
  if (!newSettings || typeof newSettings !== 'object') return false;

  const oldUrl = store.get('teamsUrl');
  const oldProfile = store.get('activeProfile', 'default');

  const sanitized = {
    teamsUrl: isTeamsAppOrigin(newSettings.teamsUrl) ? newSettings.teamsUrl : oldUrl,
    activeProfile: ALLOWED_PROFILES.has(newSettings.activeProfile) ? newSettings.activeProfile : oldProfile,
    closeToTray: Boolean(newSettings.closeToTray),
    minimizeToTray: Boolean(newSettings.minimizeToTray),
    startMinimized: Boolean(newSettings.startMinimized),
    enableUnreadBadges: Boolean(newSettings.enableUnreadBadges),
    adaptiveNetworkGuardian: Boolean(newSettings.adaptiveNetworkGuardian),
    bandwidthMode: ALLOWED_BANDWIDTH_MODES.has(newSettings.bandwidthMode) ? newSettings.bandwidthMode : 'auto',
    hardwareAcceleration: Boolean(newSettings.hardwareAcceleration),
    lowHardwareMode: Boolean(newSettings.lowHardwareMode),
    forceWayland: Boolean(newSettings.forceWayland),
    loudRingAlert: Boolean(newSettings.loudRingAlert)
  };

  store.setAll(sanitized);

  if (newSettings.clearPrivacyPin === true) {
    store.setPrivacyPin('');
  } else if (typeof newSettings.privacyPin === 'string' && /^\d{4}$/.test(newSettings.privacyPin.trim())) {
    store.setPrivacyPin(newSettings.privacyPin.trim());
  }

  if (sanitized.activeProfile !== oldProfile) {
    await switchAccountProfile(sanitized.activeProfile);
    return true;
  }

  const runtimeBroadcast = Object.assign({}, sanitized, {
    hasPrivacyPin: store.hasPrivacyPin(),
    isPrivacyLocked
  });

  allActiveWindows.forEach((win) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('config-updated', runtimeBroadcast);
    }
  });

  if (mainWindow && !mainWindow.isDestroyed() && sanitized.teamsUrl !== oldUrl) {
    mainWindow.loadURL(sanitized.teamsUrl);
  }
  return true;
});

ipcMain.handle('clear-cache', async (event) => {
  if (!isAuthorizedSettingsSender(event)) return false;
  if (browsePopoutWindow && !browsePopoutWindow.isDestroyed()) {
    allActiveWindows.delete(browsePopoutWindow);
    browsePopoutWindow.destroy();
    browsePopoutWindow = null;
    pendingPopoutTarget = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.webContents.session.clearCache();
    await mainWindow.webContents.session.clearStorageData();
    mainWindow.reload();
  }
  return true;
});

ipcMain.on('close-settings', (event) => {
  if (!isAuthorizedSettingsSender(event)) return;
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.close();
  }
});

module.exports = { isFrameUrlAllowedForSubframe };

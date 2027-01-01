// src/main/media-handler.js
// Handles WebRTC media permissions, V4L2 cameras, and Wayland/X11 screen sharing
// Hardened: Scopes media/display permissions strictly to Microsoft Teams calling origins.

const { BrowserWindow, desktopCapturer, ipcMain } = require('electron');
const path = require('path');
const {
  TRUSTED_HOST_REGEX,
  MEDIA_TRUSTED_HOST_REGEX,
  isTrustedOrigin,
  isMediaPermissionOrigin,
  checkPermissionAllowed
} = require('./security-policy');

let activePickerWindow = null;
let activePickerCallback = null;
let activePickerAudioRequested = false;
let activePickerSources = [];
let pickerIpcRegistered = false;

// Computer sound is shared only if Teams asked for it and the user ticked the box in the picker.
function buildStreams(source, wantsAudio) {
  return wantsAudio ? { video: source, audio: 'loopback' } : { video: source };
}

function alreadyChosenSource(sources, env = process.env, platform = process.platform) {
  const isWayland = platform === 'linux' && Boolean(env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland');
  return isWayland && sources.length === 1 ? sources[0] : null;
}

function closeScreenPicker() {
  if (activePickerWindow && !activePickerWindow.isDestroyed()) activePickerWindow.close();
}

function setupMediaHandlers(targetSession, getMainWindow, isLocked = () => false) {
  // 1. Scoped permission handler: camera/mic/display/clipboard restricted strictly to Teams origins
  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const originUrl = (details && details.requestingUrl) || (webContents && webContents.getURL()) || '';
    const allowed = checkPermissionAllowed(permission, originUrl);
    if (!allowed) {
      console.warn(`[Teamux Security] Denied permission "${permission}" for origin: ${originUrl}`);
    }
    callback(allowed);
  });

  targetSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const originUrl = requestingOrigin || (webContents && webContents.getURL()) || '';
    return checkPermissionAllowed(permission, originUrl);
  });

  if (targetSession.setDevicePermissionHandler) {
    targetSession.setDevicePermissionHandler((details) => {
      const originUrl = (details && details.origin) || '';
      return isMediaPermissionOrigin(originUrl);
    });
  }

  // 2. Unified Screen & Window Sharing Picker (works consistently on both X11 and Wayland)
  targetSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const requester = (request && request.frame && request.frame.url) || (request && request.securityOrigin) || '';
      if (isLocked() || !isMediaPermissionOrigin(requester)) {
        console.warn('[Teamux Security] Refused a screen sharing request.');
        callback();
        return;
      }
      const mainWindow = getMainWindow();
      if (activePickerCallback) {
        activePickerCallback();
        activePickerCallback = null;
      }
      if (activePickerWindow && !activePickerWindow.isDestroyed()) {
        activePickerWindow.close();
      }

      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: true
      });

      if (!sources || sources.length === 0) {
        callback();
        return;
      }

      // On Wayland the desktop's own dialog already asked what to share and returns that one choice
      // (a screen or a window). Showing our picker as well would ask the same question twice.
      const chosen = alreadyChosenSource(sources);
      if (chosen) {
        callback(buildStreams(chosen, false));
        return;
      }

      activePickerCallback = callback;
      activePickerSources = sources;
      activePickerAudioRequested = Boolean(request.audioRequested);
      openPickerModal(sources, mainWindow, activePickerAudioRequested);
    } catch (err) {
      console.error('[Teamux Media] Failed to handle display media request:', err);
      callback();
    }
  });

  // Register picker IPC listeners only once across profile switches
  if (!pickerIpcRegistered) {
    pickerIpcRegistered = true;

    ipcMain.on('screen-picker-select', async (event, sourceId, shareAudio) => {
      if (!activePickerWindow || BrowserWindow.fromWebContents(event.sender) !== activePickerWindow) {
        return;
      }
      if (!activePickerCallback || typeof sourceId !== 'string') return;
      try {
        // Use the list the user chose from. Asking again would open the desktop's dialog again on Wayland.
        const selected = activePickerSources.find((s) => s.id === sourceId);
        if (selected) {
          activePickerCallback(buildStreams(selected, activePickerAudioRequested && shareAudio === true));
        } else {
          activePickerCallback();
        }
      } catch (e) {
        console.error('[Teamux Media] Error selecting source:', e);
        activePickerCallback();
      } finally {
        activePickerCallback = null;
        if (activePickerWindow && !activePickerWindow.isDestroyed()) {
          activePickerWindow.close();
        }
      }
    });

    ipcMain.on('screen-picker-cancel', (event) => {
      if (!activePickerWindow || BrowserWindow.fromWebContents(event.sender) !== activePickerWindow) {
        return;
      }
      if (activePickerCallback) {
        activePickerCallback();
        activePickerCallback = null;
      }
      if (activePickerWindow && !activePickerWindow.isDestroyed()) {
        activePickerWindow.close();
      }
    });
  }
}

function openPickerModal(sources, parentWindow, audioRequested) {
  activePickerWindow = new BrowserWindow({
    title: 'Share Screen or Window - Teamux',
    parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : null,
    modal: true,
    width: 720,
    height: 540,
    resizable: true,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#1f1f23',
    webPreferences: {
      preload: path.join(__dirname, '../preload/picker-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });

  activePickerWindow.loadFile(path.join(__dirname, '../ui/picker/picker.html'));

  activePickerWindow.webContents.on('did-finish-load', () => {
    const serializedSources = sources.map((s) => ({
      id: s.id,
      name: s.name,
      thumbnail: s.thumbnail ? s.thumbnail.toDataURL() : null,
      appIcon: s.appIcon ? s.appIcon.toDataURL() : null,
      isScreen: s.id.startsWith('screen:')
    }));

    activePickerWindow.webContents.send('populate-sources', serializedSources, { audioRequested });
  });

  activePickerWindow.on('closed', () => {
    activePickerWindow = null;
    if (activePickerCallback) {
      activePickerCallback();
      activePickerCallback = null;
    }
  });
}

module.exports = { setupMediaHandlers, closeScreenPicker, buildStreams, alreadyChosenSource, isTrustedOrigin, isMediaPermissionOrigin };

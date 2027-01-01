// src/main/distribution.js
// How this copy of Teamux was distributed, and therefore who delivers its updates.
// Electron sets process.windowsStore to true when the app runs from an AppX/MSIX package.

const fs = require('fs');
const path = require('path');

function isMicrosoftStoreBuild(proc = process) {
  return Boolean(proc && proc.platform === 'win32' && proc.windowsStore === true);
}

function isSnapBuild(proc = process) {
  const env = (proc && proc.env) || {};
  return Boolean(proc && proc.platform === 'linux' && env.SNAP && env.SNAP_NAME === 'teamux');
}

// Stores own updates for their packages: Teamux never checks or installs anything there.
function isSelfUpdateEnabled(proc = process) {
  return !isMicrosoftStoreBuild(proc) && !isSnapBuild(proc);
}

// 'store'  Microsoft Store or Snap Store updates this copy.
// 'self'   Teamux can download and install the update (Windows Setup .exe, Linux AppImage).
// 'manual' Teamux can only tell the user (MSI, portable, zip, deb, pacman, tar.gz, source checkout).
function getUpdateMethod(proc = process, { isPackaged = true, exists = fs.existsSync } = {}) {
  if (!isSelfUpdateEnabled(proc)) return 'store';
  if (!isPackaged) return 'manual';
  const env = proc.env || {};
  if (proc.platform === 'linux') return env.APPIMAGE ? 'self' : 'manual';
  if (proc.platform === 'win32') {
    if (env.PORTABLE_EXECUTABLE_DIR || env.PORTABLE_EXECUTABLE_FILE) return 'manual';
    // Only the NSIS Setup installer leaves this file next to Teamux.exe.
    const uninstaller = path.win32.join(path.win32.dirname(String(proc.execPath || '')), 'Uninstall Teamux.exe');
    return exists(uninstaller) ? 'self' : 'manual';
  }
  return 'manual';
}

module.exports = { isMicrosoftStoreBuild, isSnapBuild, isSelfUpdateEnabled, getUpdateMethod };

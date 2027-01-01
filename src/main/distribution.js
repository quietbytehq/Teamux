// src/main/distribution.js
// How this copy of Teamux was distributed. Electron sets process.windowsStore
// to true when the app runs from an AppX/MSIX package (Microsoft Store build).
// In that case the Store owns updates, so the GitHub update checker is turned off.

function isMicrosoftStoreBuild(proc = process) {
  return Boolean(proc && proc.platform === 'win32' && proc.windowsStore === true);
}

function isSelfUpdateEnabled(proc = process) {
  return !isMicrosoftStoreBuild(proc);
}

module.exports = { isMicrosoftStoreBuild, isSelfUpdateEnabled };

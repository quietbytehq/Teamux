// src/ui/settings/settings.js

const settingsTitle = document.getElementById('settings-title');
const activeProfile = document.getElementById('activeProfile');
const teamsUrl = document.getElementById('teamsUrl');
const closeToTray = document.getElementById('closeToTray');
const minimizeToTray = document.getElementById('minimizeToTray');
const startMinimized = document.getElementById('startMinimized');
const enableUnreadBadges = document.getElementById('enableUnreadBadges');
const adaptiveNetworkGuardian = document.getElementById('adaptiveNetworkGuardian');
const bandwidthMode = document.getElementById('bandwidthMode');
const lowHardwareMode = document.getElementById('lowHardwareMode');
const hardwareAcceleration = document.getElementById('hardwareAcceleration');
const forceWayland = document.getElementById('forceWayland');
const privacyPin = document.getElementById('privacyPin');
const clearPrivacyPin = document.getElementById('clearPrivacyPin');
const clearPinLabel = document.getElementById('clearPinLabel');
const privacyPinHint = document.getElementById('privacyPinHint');
const currentPin = document.getElementById('currentPin');
const sharedPcMode = document.getElementById('sharedPcMode');
const autoUpdateCheck = document.getElementById('autoUpdateCheck');
const autoUpdateGroup = document.getElementById('autoUpdateGroup');
const signInProtection = document.getElementById('signInProtection');
const updateInfo = document.getElementById('updateInfo');
const managedNotice = document.getElementById('managedNotice');
const loudRingAlert = document.getElementById('loudRingAlert');

const btnSave = document.getElementById('btnSave');
const btnCancel = document.getElementById('btnCancel');
const btnClearCache = document.getElementById('btnClearCache');
const btnCheckUpdates = document.getElementById('btnCheckUpdates');
const statusMsg = document.getElementById('status-msg');

const PROTECTION_TEXT = {
  keystore: 'Saved sign-in: encrypted with this computer\'s own key store.',
  weak: 'Saved sign-in: no system keyring is available, so encryption is weak. Use Shared PC mode, or unlock or install a keyring (snap: run "sudo snap connect teamux:password-manager-service").',
  memory: 'Saved sign-in: none. It is kept in memory and disappears when Teamux closes.',
  development: 'Running from source: the saved sign-in is not encrypted. Released builds encrypt it.'
};
const UPDATE_TEXT = {
  store: 'This copy is updated automatically by the app store it came from.',
  managed: 'Updates on this computer are managed by your IT department.',
  self: 'Teamux asks before it downloads or installs anything.',
  manual: 'Teamux tells you when a new version exists; you download it yourself.'
};
let hasSavedPin = false;

async function loadCurrentSettings() {
  if (!window.settingsAPI) return;
  const config = await window.settingsAPI.getSettings();
  if (!config) return;

  if (settingsTitle && config.appVersion) {
    settingsTitle.textContent = `Teamux v${config.appVersion} Preferences`;
  }

  activeProfile.value = config.activeProfile || 'default';
  teamsUrl.value = config.teamsUrl || 'https://teams.cloud.microsoft/';
  closeToTray.checked = !!config.closeToTray;
  minimizeToTray.checked = !!config.minimizeToTray;
  startMinimized.checked = !!config.startMinimized;
  enableUnreadBadges.checked = !!config.enableUnreadBadges;
  adaptiveNetworkGuardian.checked = config.adaptiveNetworkGuardian !== false;
  bandwidthMode.value = config.bandwidthMode || 'auto';
  lowHardwareMode.checked = !!config.lowHardwareMode;
  hardwareAcceleration.checked = !!config.hardwareAcceleration;
  forceWayland.checked = !!config.forceWayland;
  loudRingAlert.checked = !!config.loudRingAlert;

  sharedPcMode.checked = !!config.sharedPcMode;
  autoUpdateCheck.checked = config.autoUpdateCheck !== false;
  signInProtection.textContent = PROTECTION_TEXT[config.signInProtection] || '';
  updateInfo.textContent = UPDATE_TEXT[config.updateMethod] || '';
  const updatesHere = config.updateMethod === 'self' || config.updateMethod === 'manual';
  autoUpdateGroup.hidden = !updatesHere;
  btnCheckUpdates.hidden = !updatesHere;
  const managed = Array.isArray(config.managed) ? config.managed : [];
  managedNotice.hidden = managed.length === 0;
  if (managed.includes('sharedPcMode')) sharedPcMode.disabled = true;
  if (managed.includes('teamsUrl')) {
    teamsUrl.disabled = true;
    if (teamsUrl.value !== config.teamsUrl) {
      teamsUrl.add(new Option(config.teamsUrl, config.teamsUrl));
      teamsUrl.value = config.teamsUrl;
    }
  }

  privacyPin.value = '';
  hasSavedPin = !!config.hasPrivacyPin;
  currentPin.style.display = hasSavedPin ? '' : 'none';
  if (config.hasPrivacyPin) {
    privacyPin.placeholder = 'New PIN (6 to 12 digits)';
    if (clearPinLabel) clearPinLabel.style.display = 'inline-flex';
    if (privacyPinHint) privacyPinHint.textContent = 'A PIN is set. To change or remove it, enter the current PIN first.';
  } else {
    privacyPin.placeholder = 'New PIN (6 to 12 digits)';
    if (clearPinLabel) clearPinLabel.style.display = 'none';
  }
}

btnSave.addEventListener('click', async () => {
  if (!window.settingsAPI) return;

  const pinVal = privacyPin.value.trim();
  const removePin = Boolean(clearPrivacyPin && clearPrivacyPin.checked && !pinVal);
  if (pinVal && !/^\d{6,12}$/.test(pinVal)) {
    statusMsg.textContent = 'The PIN must be 6 to 12 digits.';
    return;
  }
  if (hasSavedPin && (pinVal || removePin) && !currentPin.value.trim()) {
    statusMsg.textContent = 'Enter the current PIN first.';
    currentPin.focus();
    return;
  }

  const updated = {
    activeProfile: activeProfile.value,
    teamsUrl: teamsUrl.value,
    closeToTray: closeToTray.checked,
    minimizeToTray: minimizeToTray.checked,
    startMinimized: startMinimized.checked,
    enableUnreadBadges: enableUnreadBadges.checked,
    adaptiveNetworkGuardian: adaptiveNetworkGuardian.checked,
    bandwidthMode: bandwidthMode.value,
    lowHardwareMode: lowHardwareMode.checked,
    hardwareAcceleration: hardwareAcceleration.checked,
    forceWayland: forceWayland.checked,
    privacyPin: pinVal,
    clearPrivacyPin: removePin,
    currentPin: currentPin.value.trim(),
    sharedPcMode: sharedPcMode.checked,
    autoUpdateCheck: autoUpdateCheck.checked,
    loudRingAlert: loudRingAlert.checked
  };

  const result = await window.settingsAPI.saveSettings(updated);
  if (!result || !result.ok) {
    currentPin.value = '';
    const wait = result && result.retryAfterMs > 0 ? ` Try again in ${Math.ceil(result.retryAfterMs / 1000)} s.` : '';
    statusMsg.textContent = result && result.error === 'pin-wrong' ? `The current PIN is wrong.${wait}` : 'Settings were not saved.';
    return;
  }
  statusMsg.textContent = 'Settings saved!';
  setTimeout(() => {
    window.settingsAPI.closeWindow();
  }, 600);
});

btnCancel.addEventListener('click', () => {
  if (window.settingsAPI) window.settingsAPI.closeWindow();
});

btnClearCache.addEventListener('click', async () => {
  if (confirm('Clear Teamux cache and cookies for this profile? You will need to log back in.')) {
    await window.settingsAPI.clearCache();
    statusMsg.textContent = 'Cache cleared!';
  }
});

btnCheckUpdates.addEventListener('click', async () => {
  if (window.settingsAPI) {
    statusMsg.textContent = 'Checking GitHub Releases...';
    await window.settingsAPI.checkForUpdates();
    statusMsg.textContent = '';
  }
});

loadCurrentSettings();

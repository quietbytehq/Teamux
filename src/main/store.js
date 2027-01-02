// src/main/store.js
// Hardened configuration manager for Teamux with scrypt PIN hashing & 0600 file permissions

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { NEW_PIN_REGEX, hashPin, verifyPinHash } = require('./pin');
const { loadPolicy } = require('./policy');

const ALLOWED_THEMES = new Set(['default', 'oled', 'catppuccin', 'nord', 'tokyo']);
const ALLOWED_TABS = new Set(['retouch', 'tone', 'themes', 'network']);
const ALLOWED_BANDWIDTH_MODES = new Set(['auto', '720p', '480p', '360p', 'audio-only']);

function clampInt(val, min, max, fallback) {
  const n = parseInt(val, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

class SettingsStore {
  constructor() {
    this.userDataPath = app.getPath('userData');
    this.configPath = path.join(this.userDataPath, 'teamux-config.json');
    this.policy = loadPolicy();
    this.defaultStudio = {
      theme: 'default',
      beautyEnabled: false, // effects are a choice: the camera starts unchanged
      beautyLevel: 65,
      studioLightEnabled: false,
      vignetteEnabled: false,
      mirrorCamera: false,
      grayscaleEnabled: false,
      contrast: 100,
      saturation: 100,
      shadows: 0,
      ambience: 0,
      noiseGateEnabled: false,
      pushToTalkEnabled: false,
      activeTab: 'retouch',
      guardianEnabled: true,
      bandwidthMode: 'auto',
      meteredMode: false,
      migratedFromLocalStorage: false
    };
    this.defaults = {
      startMinimized: false,
      minimizeToTray: false,
      closeToTray: false,
      hardwareAcceleration: true,
      lowHardwareMode: false,
      forceWayland: false,
      teamsUrl: 'https://teams.cloud.microsoft/',
      activeProfile: 'default',
      windowBounds: { width: 1280, height: 820 },
      isMaximized: false,
      enableUnreadBadges: true,
      enableNotifications: true,
      adaptiveNetworkGuardian: true,
      bandwidthMode: 'auto',
      privacyPinHash: '',
      privacyLocked: false,
      pinFailedAttempts: 0,
      pinLockoutUntil: 0,
      sharedPcMode: false,
      autoUpdateCheck: true,
      cookiesReencrypted: false,
      loudRingAlert: false,
      studio: Object.assign({}, this.defaultStudio),
      configVersion: 4
    };
    this.data = this.load();
  }

  sanitizeStudio(raw) {
    const cur = Object.assign({}, this.defaultStudio, this.data?.studio || {});
    if (!raw || typeof raw !== 'object') return cur;
    return {
      theme: ALLOWED_THEMES.has(raw.theme) ? raw.theme : cur.theme,
      beautyEnabled: typeof raw.beautyEnabled === 'boolean' ? raw.beautyEnabled : cur.beautyEnabled,
      beautyLevel: raw.beautyLevel !== undefined ? clampInt(raw.beautyLevel, 10, 100, cur.beautyLevel) : cur.beautyLevel,
      studioLightEnabled: typeof raw.studioLightEnabled === 'boolean' ? raw.studioLightEnabled : cur.studioLightEnabled,
      vignetteEnabled: typeof raw.vignetteEnabled === 'boolean' ? raw.vignetteEnabled : cur.vignetteEnabled,
      mirrorCamera: typeof raw.mirrorCamera === 'boolean' ? raw.mirrorCamera : cur.mirrorCamera,
      grayscaleEnabled: typeof raw.grayscaleEnabled === 'boolean' ? raw.grayscaleEnabled : cur.grayscaleEnabled,
      contrast: raw.contrast !== undefined ? clampInt(raw.contrast, 50, 150, cur.contrast) : cur.contrast,
      saturation: raw.saturation !== undefined ? clampInt(raw.saturation, 0, 200, cur.saturation) : cur.saturation,
      shadows: raw.shadows !== undefined ? clampInt(raw.shadows, -50, 50, cur.shadows) : cur.shadows,
      ambience: raw.ambience !== undefined ? clampInt(raw.ambience, 0, 100, cur.ambience) : cur.ambience,
      noiseGateEnabled: typeof raw.noiseGateEnabled === 'boolean' ? raw.noiseGateEnabled : cur.noiseGateEnabled,
      pushToTalkEnabled: typeof raw.pushToTalkEnabled === 'boolean' ? raw.pushToTalkEnabled : cur.pushToTalkEnabled,
      activeTab: ALLOWED_TABS.has(raw.activeTab) ? raw.activeTab : cur.activeTab,
      guardianEnabled: typeof raw.guardianEnabled === 'boolean' ? raw.guardianEnabled : cur.guardianEnabled,
      bandwidthMode: ALLOWED_BANDWIDTH_MODES.has(raw.bandwidthMode) ? raw.bandwidthMode : cur.bandwidthMode,
      meteredMode: typeof raw.meteredMode === 'boolean' ? raw.meteredMode : cur.meteredMode,
      migratedFromLocalStorage: typeof raw.migratedFromLocalStorage === 'boolean' ? raw.migratedFromLocalStorage : cur.migratedFromLocalStorage
    };
  }

  load() {
    let loaded = Object.assign({}, this.defaults, { studio: Object.assign({}, this.defaultStudio) });
    let needsResave = false;

    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        const parsed = JSON.parse(raw);

        if (!parsed.configVersion || parsed.configVersion < 2) {
          parsed.closeToTray = false;
          parsed.minimizeToTray = false;
        }
        // Migrate legacy plaintext privacyPin into scrypt hash
        if (typeof parsed.privacyPin === 'string' && /^\d{4}$/.test(parsed.privacyPin.trim())) {
          parsed.privacyPinHash = hashPin(parsed.privacyPin.trim());
          needsResave = true;
        }
        if ('privacyPin' in parsed) {
          delete parsed.privacyPin;
          needsResave = true;
        }
        if (!parsed.configVersion || parsed.configVersion < 4) {
          parsed.configVersion = 4;
          needsResave = true;
        }

        const mergedStudio = Object.assign({}, this.defaultStudio, parsed.studio && typeof parsed.studio === 'object' ? parsed.studio : {});
        loaded = Object.assign({}, this.defaults, parsed, { studio: mergedStudio });
      }
    } catch (err) {
      console.warn('[Teamux Store] Failed to load config, using defaults:', err.message);
    }

    this.data = loaded;
    this.data.studio = this.sanitizeStudio(this.data.studio);

    if (needsResave) {
      this.save();
    } else {
      this.enforcePermissions();
    }
    return this.data;
  }

  enforcePermissions() {
    if (process.platform === 'win32') return;
    try {
      if (fs.existsSync(this.userDataPath)) fs.chmodSync(this.userDataPath, 0o700);
      if (fs.existsSync(this.configPath)) fs.chmodSync(this.configPath, 0o600);
    } catch (_) {}
  }

  save() {
    try {
      if (!fs.existsSync(this.userDataPath)) {
        fs.mkdirSync(this.userDataPath, { recursive: true, mode: 0o700 });
      }
      const cleanData = Object.assign({}, this.data);
      delete cleanData.privacyPin;
      // Write a new file and swap it in, so a power cut cannot leave a half-written config
      // (which would silently drop the PIN and the locked state).
      const tempPath = `${this.configPath}.tmp`;
      const fd = fs.openSync(tempPath, 'w', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(cleanData, null, 2), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tempPath, this.configPath);
      this.enforcePermissions();
    } catch (err) {
      console.error('[Teamux Store] Failed to save config:', err.message);
    }
  }

  isManaged(key) {
    return Object.prototype.hasOwnProperty.call(this.policy.values, key);
  }

  // Shared PC mode: the account must not outlive the window, whatever the other settings say.
  isSharedPc() {
    return this.isManaged('sharedPcMode') ? this.policy.values.sharedPcMode : this.data.sharedPcMode === true;
  }

  get(key, fallback) {
    if (key === 'privacyPin') return '';
    if (this.isManaged(key)) return this.policy.values[key];
    if (key === 'closeToTray' && this.isSharedPc()) return false;
    if (this.data[key] !== undefined) {
      return this.data[key];
    }
    return fallback !== undefined ? fallback : this.defaults[key];
  }

  set(key, value) {
    if (key === 'privacyPin') {
      this.setPrivacyPin(value);
      return;
    }
    this.data[key] = value;
    this.save();
  }

  hasPrivacyPin() {
    return typeof this.data.privacyPinHash === 'string' && this.data.privacyPinHash.includes(':');
  }

  setPrivacyPin(rawPin) {
    const trimmed = typeof rawPin === 'string' ? rawPin.trim() : '';
    if (!trimmed) {
      this.data.privacyPinHash = '';
      this.data.privacyLocked = false;
    } else if (NEW_PIN_REGEX.test(trimmed)) {
      this.data.privacyPinHash = hashPin(trimmed);
    } else {
      return false;
    }
    this.data.pinFailedAttempts = 0;
    this.data.pinLockoutUntil = 0;
    this.save();
    return true;
  }

  setLockState({ pinFailedAttempts, pinLockoutUntil }) {
    this.data.pinFailedAttempts = pinFailedAttempts;
    this.data.pinLockoutUntil = pinLockoutUntil;
    this.save();
  }

  verifyPrivacyPin(pin) {
    if (!this.hasPrivacyPin()) return true;
    return verifyPinHash(pin, this.data.privacyPinHash);
  }

  getStudio() {
    return Object.assign({}, this.data.studio);
  }

  updateStudio(partial) {
    this.data.studio = this.sanitizeStudio(partial);
    this.save();
    return this.getStudio();
  }

  getSafeAll() {
    const copy = Object.assign({}, this.data);
    delete copy.privacyPin;
    delete copy.privacyPinHash;
    delete copy.pinFailedAttempts;
    delete copy.pinLockoutUntil;
    for (const key of Object.keys(copy)) copy[key] = this.get(key);
    copy.managed = Object.keys(this.policy.values);
    copy.policyErrors = this.policy.errors.slice(0, 5);
    copy.hasPrivacyPin = this.hasPrivacyPin();
    copy.studio = this.getStudio();
    return copy;
  }

  getAll() {
    return this.getSafeAll();
  }

  setAll(newConfig) {
    const sanitizedInput = Object.assign({}, newConfig);
    delete sanitizedInput.privacyPin;
    delete sanitizedInput.privacyPinHash;
    for (const key of Object.keys(this.policy.values)) delete sanitizedInput[key];
    this.data = Object.assign({}, this.data, sanitizedInput);
    if (sanitizedInput.studio) {
      this.data.studio = this.sanitizeStudio(sanitizedInput.studio);
    }
    this.save();
  }
}

module.exports = { SettingsStore };

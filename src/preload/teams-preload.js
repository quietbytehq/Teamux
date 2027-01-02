// src/preload/teams-preload.js
// Hardened, Sandboxed Preload Script (contextIsolation: true, sandbox: true)
// Exposes minimal safe bridge via contextBridge and injects page-world hooks via webFrame.

const { contextBridge, ipcRenderer, webFrame } = require('electron');

const IS_TEAMS_ALLOWED_HOST = (() => {
  try {
    const loc = window.location;
    if (loc.href === 'about:blank') return true;
    return loc.protocol === 'https:' && /(^|\.)(teams\.cloud\.microsoft|teams\.microsoft\.com|teams\.live\.com)$/i.test(loc.hostname);
  } catch (_) {
    return false;
  }
})();

if (IS_TEAMS_ALLOWED_HOST) {
  contextBridge.exposeInMainWorld('teamuxBridge', {
    sendUnreadCount: (count) => {
      if (Number.isInteger(count) && count >= 0) {
        ipcRenderer.send('unread-badge-update', count);
      }
    },
    bringAllToFront: () => ipcRenderer.send('bring-all-to-front'),
    openPopoutView: (target) => {
      if (target && typeof target === 'object') {
        const clean = (val) => (typeof val === 'string' ? val.trim().slice(0, 80) : '');
        ipcRenderer.send('open-popout-view', {
          label: clean(target.label),
          dataTid: clean(target.dataTid),
          ariaLabel: clean(target.ariaLabel)
        });
      } else {
        ipcRenderer.send('open-popout-view');
      }
    },
    getWindowRole: () => ipcRenderer.invoke('get-window-role'),
    markPopoutTargetApplied: () => ipcRenderer.send('popout-target-applied'),
    requestShowStudio: () => ipcRenderer.send('show-studio-request'),
    // Selector canary: report (by short id only) that a Teams DOM hook stopped matching. Logged locally, never sent anywhere.
    reportSelectorCanary: (featureId) => {
      if (typeof featureId === 'string' && /^[a-z0-9-]{1,40}$/.test(featureId)) {
        ipcRenderer.send('selector-canary', featureId);
      }
    },
    setCallActive: (isActive) => ipcRenderer.send('call-state-changed', Boolean(isActive)),
    // Can only lock. Unlocking happens on the lock screen, which this page cannot reach.
    lockNow: () => ipcRenderer.send('privacy-lock-now'),
    saveStudioSettings: (partial) => ipcRenderer.invoke('save-studio-settings', partial),
    onCallStateSync: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('call-state-sync', (_ev, active) => cb(Boolean(active)));
    },
    onPopoutNavigateTarget: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('popout-navigate-target', (_ev, target) => cb(target));
    },
    onShowStudio: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('show-studio', () => cb());
    },
    onPrivacyLockState: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('privacy-lock-state', (_ev, state) => cb(state));
    },
    onStudioConfigUpdated: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('studio-config-updated', (_ev, studio) => cb(studio));
    },
    onConfigUpdated: (cb) => {
      if (typeof cb === 'function') ipcRenderer.on('config-updated', (_ev, cfg) => cb(cfg));
    }
  });
}

// BEGIN teamux-network-guardian
// Decides the video quality tier from call statistics. Self-contained (serialised with toString()
// into the page world) and extracted between these markers by test/network-guardian.test.js.
//
// Distance is not congestion: a satellite link has ~600 ms delay when perfectly healthy. So delay is
// judged against the lowest recent delay of the same call, not against a fixed number. And the
// browser's bandwidth estimate cannot rise far above what Teamux itself allows to be sent, so a low
// estimate at a low tier says nothing about the next tier up: the only way to know is to try it.
function createTeamuxNetworkGuardian() {
  const TIERS = ['audio-only', '360p', '480p', '720p'];
  const MIN_BPS = { 'audio-only': 0, '360p': 150000, '480p': 300000, '720p': 800000 };
  const BASE_HOLD = 4;      // clean samples (2.5 s each) before trying a higher tier
  const MAX_HOLD = 24;      // after repeated failed tries, wait up to a minute between them
  const PROBATION = 6;      // a higher tier that fails within this many samples counts as a failed try
  const DELAY_WINDOW = 24;  // one minute of delay history

  let tier = TIERS.length - 1;
  let delays = [];
  let badStreak = 0;
  let severeStreak = 0;
  let goodScore = 0;
  let hold = BASE_HOLD;
  let probation = 0;

  const median = (list) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];

  const reset = () => {
    tier = TIERS.length - 1;
    delays = [];
    badStreak = severeStreak = goodScore = probation = 0;
    hold = BASE_HOLD;
  };

  const moveTo = (next) => {
    if (next < tier && probation > 0) hold = Math.min(MAX_HOLD, hold * 2);
    probation = next > tier ? PROBATION : 0;
    tier = next;
    badStreak = severeStreak = goodScore = 0;
  };

  const sample = ({ rtt = 0, loss = 0, bwe = 0, limited = false } = {}, maxTier = '720p') => {
    const ceiling = Math.max(0, TIERS.indexOf(maxTier));
    if (tier > ceiling) moveTo(ceiling);

    if (rtt > 0) {
      delays.push(rtt);
      if (delays.length > DELAY_WINDOW) delays.shift();
    }
    const extraDelay = delays.length ? median(delays.slice(-3)) - Math.min(...delays) : 0;
    // The estimate stays near its 300 kbps starting value while little is sent (camera off, or nobody
    // else in the meeting). It counts only when the encoder says bandwidth is holding the video back.
    const starved = limited && bwe > 0 && bwe < MIN_BPS[TIERS[tier]];
    const severe = loss > 15 || extraDelay > 600;
    const bad = severe || starved || loss > 6 || extraDelay > 250;
    const noisy = loss > 2 || extraDelay > 100;

    if (bad) {
      badStreak++;
      severeStreak = severe ? severeStreak + 1 : 0;
      goodScore = 0;
      // Video goes off only when 360p itself cannot get through, never for delay or mild loss alone.
      const floor = severe || starved ? 0 : 1;
      // Right after a step up the estimate needs time to grow, so a low one alone gets twice as long.
      const patience = probation > 0 && loss <= 6 && extraDelay <= 250 ? 6 : 3;
      if (tier > floor && (severeStreak >= 2 || badStreak >= patience)) moveTo(tier - 1);
    } else {
      badStreak = severeStreak = 0;
      if (probation > 0 && --probation === 0) hold = BASE_HOLD;
      // Constant light loss is normal on radio links: climb more slowly, but always climb.
      goodScore += noisy ? 0.34 : 1;
      if (tier < ceiling && goodScore >= hold) moveTo(tier + 1);
    }
    return {
      tier: TIERS[tier],
      quality: severe ? 'critical' : bad ? 'poor' : (noisy || TIERS[tier] !== '720p') ? 'moderate' : 'good',
      extraDelay
    };
  };

  return { sample, reset };
}
// END teamux-network-guardian

// BEGIN teamux-selector-canary
// Self-contained factory (no outer references): it is serialised with toString() into the page world,
// and test/canary.test.js extracts it between these markers to test it under plain Node.
// Each check says when a Teams DOM hook is expected (isExpected) and whether it matched (isFound).
// If a hook is expected but missing for longer than its grace period, the check is reported once per session.
function createTeamuxSelectorCanary(options) {
  const opts = options || {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const onReport = typeof opts.onReport === 'function' ? opts.onReport : () => {};
  const checks = Array.isArray(opts.checks) ? opts.checks.filter((c) => c && typeof c.id === 'string') : [];
  const graceFor = (check) => {
    const override = typeof opts.graceMs === 'function' ? opts.graceMs(check) : opts.graceMs;
    const g = Number.isFinite(override) ? override : check.graceMs;
    return Number.isFinite(g) && g >= 0 ? g : 60000;
  };
  const missingSince = new Map();
  const reported = new Set();

  return {
    tick() {
      const t = now();
      const newlyReported = [];
      for (const check of checks) {
        if (reported.has(check.id)) continue;
        let expected = false;
        try { expected = Boolean(check.isExpected()); } catch (_) { expected = false; }
        if (!expected) { missingSince.delete(check.id); continue; }
        // A check that throws counts as found: the canary must never cry wolf because of its own bug.
        let found = true;
        try { found = Boolean(check.isFound()); } catch (_) { found = true; }
        if (found) { missingSince.delete(check.id); continue; }
        if (!missingSince.has(check.id)) missingSince.set(check.id, t);
        if (t - missingSince.get(check.id) >= graceFor(check)) {
          reported.add(check.id);
          missingSince.delete(check.id);
          newlyReported.push(check.id);
          try { log(`[Teamux Canary] ${check.id}: selector not found`); } catch (_) {}
          try { onReport(check); } catch (_) {}
        }
      }
      return newlyReported;
    },
    reported() {
      return Array.from(reported);
    }
  };
}
// END teamux-selector-canary

// Page-world hook function executed directly in the main world (bypasses CSP via webFrame)
function initTeamuxPageHook(createSelectorCanary, createNetworkGuardian) {
  if (window.__teamuxInitialized) return;
  window.__teamuxInitialized = true;

  // Align JS navigator.userAgentData brands/versions/platform with HTTP Sec-CH-UA headers
  try {
    const uaMatch = typeof navigator !== 'undefined' && navigator.userAgent
      ? navigator.userAgent.match(/Chrome\/((\d+)\.[^\s]+)/)
      : null;
    if (uaMatch && typeof Navigator !== 'undefined' && Navigator.prototype) {
      const uaFullVersion = uaMatch[1];
      const uaMajor = uaMatch[2];
      const platformName = /Windows/i.test(navigator.userAgent) ? 'Windows' : 'Linux';
      const origDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgentData');
      const origUAData = origDesc && origDesc.get ? origDesc.get.call(navigator) : navigator.userAgentData;
      const baseProto = origUAData ? Object.getPrototypeOf(origUAData) : Object.prototype;

      const brands = Object.freeze([
        Object.freeze({ brand: 'Chromium', version: uaMajor }),
        Object.freeze({ brand: 'Google Chrome', version: uaMajor }),
        Object.freeze({ brand: 'Not_A Brand', version: '24' })
      ]);
      const fullVersionList = Object.freeze([
        Object.freeze({ brand: 'Chromium', version: uaFullVersion }),
        Object.freeze({ brand: 'Google Chrome', version: uaFullVersion }),
        Object.freeze({ brand: 'Not_A Brand', version: '24.0.0.0' })
      ]);

      const syncedUAData = Object.create(baseProto);
      Object.defineProperties(syncedUAData, {
        brands: { configurable: true, enumerable: true, get() { return brands; } },
        mobile: { configurable: true, enumerable: true, get() { return false; } },
        platform: { configurable: true, enumerable: true, get() { return platformName; } },
        toJSON: {
          configurable: true,
          value() {
            return {
              brands: brands.map((b) => ({ brand: b.brand, version: b.version })),
              mobile: false,
              platform: platformName
            };
          }
        },
        getHighEntropyValues: {
          configurable: true,
          async value(hints) {
            let base = {};
            if (origUAData && typeof origUAData.getHighEntropyValues === 'function') {
              try {
                base = await origUAData.getHighEntropyValues(hints);
              } catch (_) {}
            }
            const out = Object.assign({}, base, {
              brands: brands.map((b) => ({ brand: b.brand, version: b.version })),
              mobile: false,
              platform: platformName
            });
            if (Array.isArray(hints) && hints.includes('fullVersionList')) {
              out.fullVersionList = fullVersionList.map((b) => ({ brand: b.brand, version: b.version }));
            }
            if (Array.isArray(hints) && hints.includes('uaFullVersion')) {
              out.uaFullVersion = uaFullVersion;
            }
            return out;
          }
        }
      });

      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        configurable: true,
        enumerable: true,
        get() { return syncedUAData; }
      });
    }
  } catch (_) {}

  const isTopFrame = (() => {
    try { return window.top === window.self; } catch (_) { return false; }
  })();

  const runtimeConfig = {
    lowHardwareMode: false,
    adaptiveNetworkGuardian: true,
    bandwidthMode: 'auto',
    isPrivacyLocked: false,
    loudRingAlert: false
  };

  const safeLsGet = (key, fallback = null) => {
    try {
      const val = localStorage.getItem(key);
      return val === null ? fallback : val;
    } catch (_) {
      return fallback;
    }
  };

  // -------------------------------------------------------------
  // 1. Studio Camera, Audio & Away Slate State
  // -------------------------------------------------------------
  const studioState = {
    beautyEnabled: false,
    beautyLevel: 65,
    studioLightEnabled: false,
    vignetteEnabled: false,
    mirrorCamera: false,
    awaySlateActive: false,

    grayscaleEnabled: false,
    contrast: 100,
    saturation: 100,
    shadows: 0,
    ambience: 0,

    noiseGateEnabled: false,
    pushToTalkEnabled: false,
    pttActive: false,

    activeTab: 'retouch',
    isComparing: false,
    activeVideoStream: null
  };

  let cachedFilterKey = '';
  let cachedFilterStr = 'none';
  function getCachedFilterString() {
    const key = `${studioState.studioLightEnabled}|${studioState.grayscaleEnabled}|${studioState.contrast}|${studioState.saturation}|${studioState.shadows}|${studioState.ambience}`;
    if (key === cachedFilterKey) return cachedFilterStr;
    cachedFilterKey = key;

    let cVal = studioState.contrast;
    let sVal = studioState.saturation;
    let bVal = 100;
    if (studioState.studioLightEnabled) { bVal += 6; cVal = Math.round(cVal * 1.03); sVal = Math.round(sVal * 1.04); }
    if (studioState.shadows !== 0) { bVal += Math.round(studioState.shadows * 0.30); cVal = Math.round(cVal * (1 - studioState.shadows * 0.0018)); }
    if (studioState.ambience > 0) { bVal += Math.round(studioState.ambience * 0.07); }

    const parts = [];
    if (bVal !== 100) parts.push(`brightness(${bVal}%)`);
    if (cVal !== 100) parts.push(`contrast(${cVal}%)`);
    if (studioState.grayscaleEnabled) {
      parts.push('grayscale(100%)');
    } else {
      if (sVal !== 100) parts.push(`saturate(${sVal}%)`);
      if (studioState.ambience > 0) {
        const sepiaPct = Math.round((studioState.ambience / 100) * 16);
        if (sepiaPct > 0) parts.push(`sepia(${sepiaPct}%)`);
      }
    }
    cachedFilterStr = parts.length > 0 ? parts.join(' ') : 'none';
    return cachedFilterStr;
  }

  let studioSaveTimer = null;
  function persistAllStudioSettings(extra = {}) {
    clearTimeout(studioSaveTimer);
    studioSaveTimer = setTimeout(() => {
      window.teamuxBridge?.saveStudioSettings(Object.assign({
        theme: currentTheme,
        beautyEnabled: studioState.beautyEnabled,
        beautyLevel: studioState.beautyLevel,
        studioLightEnabled: studioState.studioLightEnabled,
        vignetteEnabled: studioState.vignetteEnabled,
        mirrorCamera: studioState.mirrorCamera,
        grayscaleEnabled: studioState.grayscaleEnabled,
        contrast: studioState.contrast,
        saturation: studioState.saturation,
        shadows: studioState.shadows,
        ambience: studioState.ambience,
        noiseGateEnabled: studioState.noiseGateEnabled,
        pushToTalkEnabled: studioState.pushToTalkEnabled,
        activeTab: studioState.activeTab,
        guardianEnabled: networkState.guardianEnabled,
        bandwidthMode: networkState.bandwidthMode,
        meteredMode: networkState.meteredMode
      }, extra)).catch(() => {});
    }, 180);
  }

  function saveStudioSettings() {
    persistAllStudioSettings();
  }

  function hasAnyStudioVisualEffect() {
    return (
      studioState.beautyEnabled ||
      studioState.studioLightEnabled ||
      studioState.vignetteEnabled ||
      studioState.mirrorCamera ||
      studioState.awaySlateActive ||
      studioState.grayscaleEnabled ||
      studioState.contrast !== 100 ||
      studioState.saturation !== 100 ||
      studioState.shadows !== 0 ||
      studioState.ambience !== 0
    );
  }

  // -------------------------------------------------------------
  // 1b. App Themes Engine (5 Built-in Themes)
  // -------------------------------------------------------------
  const THEMES = {
    default: {
      id: 'default', name: 'Teams Default', emoji: '🖥️',
      description: 'Microsoft Teams native appearance',
      swatches: ['#201f1f', '#2d2c2c', '#6264a7']
    },
    oled: {
      id: 'oled', name: 'OLED Midnight', emoji: '🌌',
      description: 'True pitch black with neon electric blue',
      swatches: ['#000000', '#121212', '#38bdf8'],
      vars: {
        bg1: '#000000', bg2: '#080808', bg3: '#121212', bg4: '#1a1a1a',
        subtle: 'rgba(255,255,255,0.04)', subtleHover: 'rgba(255,255,255,0.08)', subtlePressed: 'rgba(255,255,255,0.12)',
        brand: '#38bdf8', brandHover: '#60a5fa', brandPressed: '#0284c7', brandFg: '#38bdf8',
        fg1: '#ffffff', fg2: '#a3a3a3', fg3: '#737373', fg4: '#525252',
        stroke1: '#262626', stroke2: '#1a1a1a', strokeSubtle: '#141414', shadow: 'rgba(0,0,0,0.9)'
      }
    },
    catppuccin: {
      id: 'catppuccin', name: 'Catppuccin Mocha', emoji: '☕',
      description: 'Soothing developer pastel & mauve',
      swatches: ['#1e1e2e', '#313244', '#cba6f7'],
      vars: {
        bg1: '#1e1e2e', bg2: '#181825', bg3: '#313244', bg4: '#45475a',
        subtle: 'rgba(205,214,244,0.05)', subtleHover: 'rgba(205,214,244,0.09)', subtlePressed: 'rgba(205,214,244,0.14)',
        brand: '#cba6f7', brandHover: '#b4befe', brandPressed: '#a6e3a1', brandFg: '#cba6f7',
        fg1: '#cdd6f4', fg2: '#bac2de', fg3: '#a6adc8', fg4: '#6c7086',
        stroke1: '#313244', stroke2: '#45475a', strokeSubtle: '#26283b', shadow: 'rgba(17,17,27,0.8)'
      }
    },
    nord: {
      id: 'nord', name: 'Nord Frost', emoji: '❄️',
      description: 'Arctic slates & crisp polar cyan',
      swatches: ['#2e3440', '#3b4252', '#88c0d0'],
      vars: {
        bg1: '#2e3440', bg2: '#242933', bg3: '#3b4252', bg4: '#434c5e',
        subtle: 'rgba(236,239,244,0.05)', subtleHover: 'rgba(236,239,244,0.09)', subtlePressed: 'rgba(236,239,244,0.14)',
        brand: '#88c0d0', brandHover: '#81a1c1', brandPressed: '#5e81ac', brandFg: '#88c0d0',
        fg1: '#eceff4', fg2: '#e5e9f0', fg3: '#d8dee9', fg4: '#4c566a',
        stroke1: '#434c5e', stroke2: '#4c566a', strokeSubtle: '#3b4252', shadow: 'rgba(36,41,51,0.8)'
      }
    },
    tokyo: {
      id: 'tokyo', name: 'Tokyo Night', emoji: '🌆',
      description: 'Deep navy twilight & neon cyan/magenta',
      swatches: ['#1a1b26', '#24283b', '#7dcfff'],
      vars: {
        bg1: '#1a1b26', bg2: '#16161e', bg3: '#24283b', bg4: '#292e42',
        subtle: 'rgba(192,202,245,0.05)', subtleHover: 'rgba(192,202,245,0.09)', subtlePressed: 'rgba(192,202,245,0.14)',
        brand: '#7dcfff', brandHover: '#bb9af7', brandPressed: '#7aa2f7', brandFg: '#7dcfff',
        fg1: '#c0caf5', fg2: '#a9b1d6', fg3: '#787c99', fg4: '#565f89',
        stroke1: '#292e42', stroke2: '#3b4261', strokeSubtle: '#1f2335', shadow: 'rgba(22,22,30,0.85)'
      }
    }
  };

  let currentTheme = 'default';

  function generateThemeCSS(themeKey) {
    const theme = THEMES[themeKey];
    if (!theme || !theme.vars) return '';
    const v = theme.vars;
    return `
      :root, [data-theme], body, #root, #app, .fui-FluentProvider {
        --colorNeutralBackground1: ${v.bg1} !important; --colorNeutralBackground1Hover: ${v.bg2} !important;
        --colorNeutralBackground1Pressed: ${v.bg3} !important; --colorNeutralBackground1Selected: ${v.bg2} !important;
        --colorNeutralBackground2: ${v.bg2} !important; --colorNeutralBackground2Hover: ${v.bg3} !important;
        --colorNeutralBackground2Pressed: ${v.bg1} !important; --colorNeutralBackground2Selected: ${v.bg3} !important;
        --colorNeutralBackground3: ${v.bg3} !important; --colorNeutralBackground3Hover: ${v.bg4} !important;
        --colorNeutralBackground3Pressed: ${v.bg2} !important; --colorNeutralBackground3Selected: ${v.bg4} !important;
        --colorNeutralBackground4: ${v.bg4} !important; --colorNeutralBackground5: ${v.bg4} !important;
        --colorNeutralBackground6: ${v.bg3} !important;
        --colorNeutralBackgroundAlpha: ${v.subtle} !important; --colorNeutralBackgroundAlpha2: ${v.subtleHover} !important;
        --colorSubtleBackground: transparent !important; --colorSubtleBackgroundHover: ${v.subtleHover} !important;
        --colorSubtleBackgroundPressed: ${v.subtlePressed} !important; --colorSubtleBackgroundSelected: ${v.subtleHover} !important;
        --colorBrandBackground: ${v.brand} !important; --colorBrandBackgroundHover: ${v.brandHover} !important;
        --colorBrandBackgroundPressed: ${v.brandPressed} !important; --colorBrandBackgroundSelected: ${v.brand} !important;
        --colorBrandForeground1: ${v.brandFg} !important; --colorBrandForeground2: ${v.brandFg} !important;
        --colorBrandForegroundInverted: ${v.bg1} !important;
        --colorNeutralForeground1: ${v.fg1} !important; --colorNeutralForeground2: ${v.fg2} !important;
        --colorNeutralForeground3: ${v.fg3} !important; --colorNeutralForeground4: ${v.fg4} !important;
        --colorNeutralForegroundDisabled: ${v.fg4} !important; --colorNeutralForegroundOnBrand: #ffffff !important;
        --colorNeutralStroke1: ${v.stroke1} !important; --colorNeutralStroke2: ${v.stroke2} !important;
        --colorNeutralStrokeSubtle: ${v.strokeSubtle} !important;
      }
      html, body, #root, #app, [data-tid="app-layout"], [class*="app-layout"] { background-color: ${v.bg1} !important; color: ${v.fg1} !important; }
      header, [data-tid="app-header"], .fui-Toolbar, [class*="app-header"] { background-color: ${v.bg2} !important; border-bottom: 1px solid ${v.stroke1} !important; }
      [data-tid="app-bar"], nav[aria-label*="App bar"], [class*="app-bar"], [data-tid="app-bar-items"] { background-color: ${v.bg2} !important; border-right: 1px solid ${v.stroke1} !important; }
      [data-tid="chat-list"], [data-tid="team-list"], [data-tid="channel-list"], [class*="chat-list"] { background-color: ${v.bg2} !important; border-right: 1px solid ${v.stroke1} !important; }
      [data-tid*="chat-list-item"][aria-selected="true"], [data-tid*="chat-list-item"].active, [data-tid*="channel-list-item"][aria-selected="true"] { background-color: ${v.bg3} !important; border-left: 3px solid ${v.brand} !important; }
      [data-tid="chat-pane"], [data-tid="message-pane"], [role="main"], [data-tid="team-channel-pane"] { background-color: ${v.bg1} !important; }
      [data-tid="search-input"], [data-tid="search-box"], input[placeholder*="Search"] { background-color: ${v.bg3} !important; color: ${v.fg1} !important; border: 1px solid ${v.stroke1} !important; border-radius: 8px !important; }
      [data-tid="chat-input-control"], [data-tid="ckeditor"], [class*="chat-input"], [data-tid="ckeditor-chat-input"] { background-color: ${v.bg3} !important; border-radius: 10px !important; border: 1px solid ${v.stroke1} !important; }
      .fui-PopoverSurface, .fui-MenuPopover, .fui-DialogSurface, [role="menu"], [role="dialog"], [role="listbox"] { background-color: ${v.bg4} !important; color: ${v.fg1} !important; border: 1px solid ${v.stroke1} !important; border-radius: 10px !important; box-shadow: 0 12px 32px ${v.shadow} !important; }
      *::-webkit-scrollbar { width: 6px !important; height: 6px !important; }
      *::-webkit-scrollbar-track { background: transparent !important; }
      *::-webkit-scrollbar-thumb { background: ${v.stroke2} !important; border-radius: 6px !important; }
      *::-webkit-scrollbar-thumb:hover { background: ${v.brand} !important; }
    `;
  }

  function applyTheme(themeKey, skipSave = false) {
    if (!THEMES[themeKey]) themeKey = 'default';
    currentTheme = themeKey;
    if (!skipSave) persistAllStudioSettings();
    let styleTag = document.getElementById('teamux-theme-styles');
    if (!styleTag) {
      styleTag = document.createElement('style');
      styleTag.id = 'teamux-theme-styles';
      const target = document.head || document.documentElement;
      if (target) target.appendChild(styleTag);
    }
    if (styleTag) styleTag.textContent = generateThemeCSS(themeKey);
  }

  try { if (isTopFrame && typeof document !== 'undefined') applyTheme(currentTheme); } catch (_) {}

  // -------------------------------------------------------------
  // 2. Stream Lifecycle Tracking & Dynamic Background Throttling
  // -------------------------------------------------------------
  const activeStreams = new Set();
  let currentCameraContext = null;
  let currentAudioContextCtrl = null;
  let syncedRemoteCallActive = false;
  let lastReportedLocalCall = null;
  let isBrowsePopoutWindow = false;
  let popoutNavTimer = null;

  function collectAllRoots(root, out = []) {
    if (!root) return out;
    out.push(root);
    try {
      const all = root.querySelectorAll('*');
      for (const el of all) {
        if (el.shadowRoot) collectAllRoots(el.shadowRoot, out);
      }
    } catch (_) {}
    return out;
  }

  function hasLivePeerConnection() {
    for (const pc of networkState.activePeerConnections) {
      if (
        pc &&
        (pc.connectionState === 'connected' ||
         pc.connectionState === 'connecting' ||
         pc.iceConnectionState === 'connected' ||
         pc.iceConnectionState === 'completed')
      ) {
        return true;
      }
    }
    return false;
  }

  const ACTIVE_CALL_DOM_SELECTOR = [
    '#hangup-button',
    '[data-tid="hangup-button"]',
    '[data-tid*="hangup" i]',
    '[data-tid="call-duration"]',
    '[data-tid="calling-header"]',
    '[data-tid="calling-screen"]',
    'button[aria-label="Leave" i]',
    'button[aria-label*="Leave call" i]',
    'button[aria-label*="Hang up" i]'
  ].join(', ');

  function hasActiveCallDOM() {
    if (!isTopFrame || typeof document === 'undefined' || !document.body) return false;
    // Fast C++ query first to avoid expensive querySelectorAll('*') scans
    const fastCheck = (doc) => {
      if (!doc) return false;
      try {
        const direct = doc.querySelectorAll(ACTIVE_CALL_DOM_SELECTOR);
        for (const el of direct) {
          if (el.getClientRects && el.getClientRects().length > 0) return true;
        }
      } catch (_) {}
      return false;
    };
    if (fastCheck(document)) return true;
    const frames = document.querySelectorAll('iframe');
    for (const fr of frames) {
      try {
        if (fastCheck(fr.contentDocument)) return true;
      } catch (_) {}
    }
    return false;
  }

  function isLocalCallActive() {
    return activeStreams.size > 0 || hasLivePeerConnection() || hasActiveCallDOM();
  }

  function isCallInProgress() {
    return !isBrowsePopoutWindow && (syncedRemoteCallActive || isLocalCallActive());
  }

  function hasHorizontallyFlippedTransform(el) {
    if (!el || typeof window.getComputedStyle !== 'function') return false;
    try {
      const tr = window.getComputedStyle(el).transform;
      if (!tr || tr === 'none') return false;
      const m = tr.match(/^matrix\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)/);
      if (!m) return false;
      const a = parseFloat(m[1]);
      const b = parseFloat(m[2]);
      const c = parseFloat(m[3]);
      const d = parseFloat(m[4]);
      return a < -0.5 && Math.abs(b) < 0.1 && Math.abs(c) < 0.1 && d > 0.5;
    } catch (_) {
      return false;
    }
  }

  let hadAnyUnmirroredNodes = false;

  function syncSelfViewMirrorState() {
    if (typeof document === 'undefined' || !document.body) return;
    const shouldUnmirror = Boolean(studioState.awaySlateActive || networkState.currentTier === 'audio-only');
    if (!shouldUnmirror && !hadAnyUnmirroredNodes) return;

    const processDoc = (doc) => {
      if (!doc) return;
      if (!shouldUnmirror) {
        let unmirrored = [];
        try { unmirrored = doc.querySelectorAll('[data-teamux-unmirrored="1"]'); } catch (_) {}
        for (const el of unmirrored) {
          const prev = el.getAttribute('data-teamux-prev-transform') || '';
          if (prev) el.style.transform = prev;
          else el.style.removeProperty('transform');
          el.removeAttribute('data-teamux-unmirrored');
          el.removeAttribute('data-teamux-prev-transform');
        }
        return;
      }

      let videos = [];
      try { videos = doc.querySelectorAll('video'); } catch (_) {}
      for (const v of videos) {
        let cur = v;
        for (let depth = 0; depth < 4 && cur && cur.nodeType === 1; depth++) {
          if (cur.getAttribute('data-teamux-unmirrored') === '1') break;
          if (hasHorizontallyFlippedTransform(cur)) {
            const prevInline = cur.style.getPropertyValue('transform') || '';
            if (prevInline) cur.setAttribute('data-teamux-prev-transform', prevInline);
            cur.setAttribute('data-teamux-unmirrored', '1');
            cur.style.setProperty('transform', 'scaleX(1)', 'important');
            hadAnyUnmirroredNodes = true;
            break;
          }
          cur = cur.parentElement;
        }
      }
    };

    processDoc(document);
    const frames = document.querySelectorAll('iframe');
    for (const fr of frames) {
      try { processDoc(fr.contentDocument); } catch (_) {}
    }
    if (!shouldUnmirror) hadAnyUnmirroredNodes = false;
  }

  function hasReturnToCallPip() {
    if (!isTopFrame || typeof document === 'undefined') return false;
    const pipSel = '[data-tid="return-to-call-button"], [data-tid="calling-header-return-button"], [data-tid*="calling-pip" i], [data-tid*="calling-mini" i], [aria-label*="Return to call" i], [aria-label*="Back to call" i], [aria-label*="Return to meeting" i]';
    const checkDocFast = (doc) => {
      if (!doc) return false;
      try {
        const el = doc.querySelector(pipSel);
        if (el && el.getClientRects && el.getClientRects().length > 0) return true;
      } catch (_) {}
      return false;
    };
    if (checkDocFast(document)) return true;
    for (const fr of document.querySelectorAll('iframe')) {
      try { if (checkDocFast(fr.contentDocument)) return true; } catch (_) {}
    }
    return false;
  }

  function registerStream(stream) {
    if (!stream) return stream;
    activeStreams.add(stream);

    stream.getTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (stream.getTracks().every((t) => t.readyState === 'ended')) {
          activeStreams.delete(stream);
          updateActiveCallBanner();
        }
      });
    });

    updateActiveCallBanner();
    return stream;
  }

  const activeAudioCtrls = new Set();
  const activeCameraContexts = new Set();
  let lowHwRawVideoTrack = null;
  let lowHwSlateCtrl = null;

  function renderSlateCardToCanvas(targetCanvas, targetCtx) {
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.filter = 'none';
    targetCtx.globalAlpha = 1.0;
    targetCtx.globalCompositeOperation = 'source-over';

    const bgGrad = targetCtx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, '#090d1f');
    bgGrad.addColorStop(0.5, '#1e1b4b');
    bgGrad.addColorStop(1, '#311042');
    targetCtx.fillStyle = bgGrad;
    targetCtx.fillRect(0, 0, w, h);

    const orb1 = targetCtx.createRadialGradient(w * 0.2, h * 0.25, 10, w * 0.2, h * 0.25, w * 0.35);
    orb1.addColorStop(0, 'rgba(56, 189, 248, 0.26)');
    orb1.addColorStop(1, 'rgba(56, 189, 248, 0)');
    targetCtx.fillStyle = orb1;
    targetCtx.fillRect(0, 0, w, h);

    const orb2 = targetCtx.createRadialGradient(w * 0.82, h * 0.78, 10, w * 0.82, h * 0.78, w * 0.38);
    orb2.addColorStop(0, 'rgba(236, 72, 153, 0.26)');
    orb2.addColorStop(1, 'rgba(236, 72, 153, 0)');
    targetCtx.fillStyle = orb2;
    targetCtx.fillRect(0, 0, w, h);

    const cardW = Math.min(w * 0.82, 540);
    const cardH = Math.min(h * 0.68, 250);
    const cardX = (w - cardW) / 2;
    const cardY = (h - cardH) / 2;
    const radius = 20;

    targetCtx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    targetCtx.beginPath();
    if (typeof targetCtx.roundRect === 'function') targetCtx.roundRect(cardX, cardY, cardW, cardH, radius);
    else targetCtx.rect(cardX, cardY, cardW, cardH);
    targetCtx.fill();

    const borderGrad = targetCtx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    borderGrad.addColorStop(0, '#38bdf8');
    borderGrad.addColorStop(0.35, '#a855f7');
    borderGrad.addColorStop(0.7, '#ec4899');
    borderGrad.addColorStop(1, '#fbbf24');
    targetCtx.lineWidth = 3;
    targetCtx.strokeStyle = borderGrad;
    targetCtx.stroke();

    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.font = 'bold 13px "Segoe UI", system-ui, sans-serif';
    targetCtx.fillStyle = '#fbbf24';
    targetCtx.fillText('☕  STEPPED AWAY FOR A MOMENT', w / 2, cardY + cardH * 0.22);

    const titleSize = Math.max(28, Math.min(46, Math.round(w * 0.06)));
    targetCtx.font = `800 ${titleSize}px "Segoe UI", system-ui, sans-serif`;
    const textGrad = targetCtx.createLinearGradient(w * 0.25, 0, w * 0.75, 0);
    textGrad.addColorStop(0, '#38bdf8');
    textGrad.addColorStop(0.35, '#c084fc');
    textGrad.addColorStop(0.7, '#f472b6');
    textGrad.addColorStop(1, '#fbbf24');
    targetCtx.fillStyle = textGrad;
    targetCtx.fillText('Be Right Back!', w / 2, cardY + cardH * 0.46);

    targetCtx.font = '500 15px "Segoe UI", system-ui, sans-serif';
    targetCtx.fillStyle = '#e2e8f0';
    targetCtx.fillText("I'll be back in the meeting shortly — thank you!", w / 2, cardY + cardH * 0.67);
  }

  function renderAudioFirstStaticToCanvas(targetCanvas, targetCtx) {
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.filter = 'none';
    targetCtx.globalAlpha = 1.0;
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.fillStyle = '#0f172a';
    targetCtx.fillRect(0, 0, w, h);

    targetCtx.fillStyle = '#ef4444';
    targetCtx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.fillText('Audio-First Mode Active', w / 2 + 8, h / 2 - 20);

    targetCtx.fillStyle = '#94a3b8';
    targetCtx.font = '14px "Segoe UI", system-ui, sans-serif';
    targetCtx.fillText('Video upload paused to protect voice audio quality.', w / 2, h / 2 + 14);
    targetCtx.fillText('Resuming automatically when network clears.', w / 2, h / 2 + 36);
  }

  function cleanupLowHwSlate() {
    if (!lowHwSlateCtrl) return;
    clearTimeout(lowHwSlateCtrl.timer);
    try { lowHwSlateCtrl.track.stop(); } catch (_) {}
    lowHwSlateCtrl = null;
  }

  function syncLowHwSlateSwap() {
    if (!lowHwRawVideoTrack || lowHwRawVideoTrack.readyState === 'ended') return;
    const needSlate = Boolean(studioState.awaySlateActive || networkState.currentTier === 'audio-only');
    if (needSlate) {
      if (!lowHwSlateCtrl) {
        const sCanvas = document.createElement('canvas');
        sCanvas.width = 640;
        sCanvas.height = 360;
        const sCtx = sCanvas.getContext('2d', { alpha: false });
        const bgCache = document.createElement('canvas');
        bgCache.width = 640;
        bgCache.height = 360;
        const bgCtx = bgCache.getContext('2d', { alpha: false });
        let lastMode = '';

        const drawTick = () => {
          if (!lowHwSlateCtrl) return;
          const mode = networkState.currentTier === 'audio-only' ? 'audio' : 'brb';
          if (mode !== lastMode) {
            lastMode = mode;
            if (mode === 'audio') renderAudioFirstStaticToCanvas(bgCache, bgCtx);
            else renderSlateCardToCanvas(bgCache, bgCtx);
          }
          sCtx.drawImage(bgCache, 0, 0);
          const t = performance.now() / 1000;
          if (mode === 'audio') {
            const pulse = 0.55 + 0.45 * Math.sin(t * 2.5);
            sCtx.fillStyle = `rgba(239, 68, 68, ${pulse.toFixed(2)})`;
            sCtx.beginPath();
            sCtx.arc(320 - 142, 180 - 21, 6, 0, Math.PI * 2);
            sCtx.fill();
          } else {
            const cardH = Math.min(360 * 0.68, 250);
            const cardY = (360 - cardH) / 2;
            const activeDot = Math.floor(t * 2.5) % 3;
            const pulse = 0.55 + 0.45 * Math.sin(t * 4.0);
            const dotColors = ['#38bdf8', '#c084fc', '#f472b6'];
            for (let i = 0; i < 3; i++) {
              sCtx.beginPath();
              sCtx.arc(320 - 18 + i * 18, cardY + cardH * 0.84, i === activeDot ? 4.5 + pulse * 1.5 : 3.5, 0, Math.PI * 2);
              sCtx.fillStyle = i === activeDot ? dotColors[i] : 'rgba(148, 163, 184, 0.45)';
              sCtx.fill();
            }
          }
          lowHwSlateCtrl.timer = setTimeout(drawTick, 125);
        };

        const stream = sCanvas.captureStream(8);
        const track = stream.getVideoTracks()[0];
        lowHwSlateCtrl = { track, timer: null };
        drawTick();
      }
      networkState.activeSenders.forEach((sender) => {
        if (sender && sender.track && sender.track.kind === 'video' && sender.track !== lowHwSlateCtrl.track) {
          sender.replaceTrack(lowHwSlateCtrl.track).catch(() => {});
        }
      });
    } else if (lowHwSlateCtrl) {
      networkState.activeSenders.forEach((sender) => {
        if (sender && sender.track === lowHwSlateCtrl.track) {
          sender.replaceTrack(lowHwRawVideoTrack).catch(() => {});
        }
      });
      cleanupLowHwSlate();
    }
  }

  function stopAllStreams() {
    cleanupLowHwSlate();
    lowHwRawVideoTrack = null;
    activeCameraContexts.forEach((ctxCtrl) => {
      try { ctxCtrl.cleanup(); } catch (_) {}
    });
    activeCameraContexts.clear();
    currentCameraContext = null;

    activeAudioCtrls.forEach((ctrl) => {
      try { ctrl.cleanup(); } catch (_) {}
    });
    activeAudioCtrls.clear();
    currentAudioContextCtrl = null;

    activeStreams.forEach((stream) => {
      try {
        stream.getTracks().forEach((track) => {
          if (track.readyState !== 'ended') track.stop();
        });
      } catch (_) {}
    });
    activeStreams.clear();
    updateActiveCallBanner();
  }

  // -------------------------------------------------------------
  // 2b. Adaptive Network Guardian + Metered Hotspot & Data Saved
  // -------------------------------------------------------------
  const QUALITY_PROFILES = {
    '720p': { id: '720p', name: 'Full HD (Normal)', width: 1280, height: 720, fps: 30, maxBitrate: 2000000, badge: '720p', icon: '🚀' },
    '480p': { id: '480p', name: 'Balanced Office', width: 854, height: 480, fps: 20, maxBitrate: 500000, badge: '480p', icon: '⚖️' },
    '360p': { id: '360p', name: 'Eco Saver', width: 640, height: 360, fps: 15, maxBitrate: 250000, badge: '360p', icon: '📉' },
    'audio-only': { id: 'audio-only', name: 'Audio-First Priority', width: 480, height: 270, fps: 1, maxBitrate: 30000, badge: 'Voice Only', icon: '🔴' }
  };

  const networkState = {
    guardianEnabled: true,
    bandwidthMode: 'auto',
    meteredMode: false,
    currentTier: '720p',
    currentRtt: 0,
    currentLoss: 0,
    currentBitrate: 0,
    bytesSaved: 0,
    audioFirstEngaged: false,
    networkQuality: 'good',
    limitNotApplied: false,
    bandwidthLimited: false,
    activePeerConnections: new Set(),
    activeSenders: new Set()
  };

  function saveNetworkSettings() {
    persistAllStudioSettings();
  }

  let telemetryTimer = null;

  function startTelemetryIfNeeded() {
    if (telemetryTimer || networkState.activePeerConnections.size === 0) return;
    telemetryTimer = setInterval(pollWebRtcTelemetry, 2500);
  }

  function stopTelemetryIfIdle() {
    if (telemetryTimer && networkState.activePeerConnections.size === 0) {
      clearInterval(telemetryTimer);
      telemetryTimer = null;
      networkGuardian.reset(); // the next call starts fresh
      evaluateAndApplyAdaptiveNetwork(0, 0, 0);
    }
  }

  const OrigRTCPeerConnection = typeof RTCPeerConnection !== 'undefined' ? RTCPeerConnection : null;
  if (OrigRTCPeerConnection) {
    window.RTCPeerConnection = function (...args) {
      const pc = new OrigRTCPeerConnection(...args);
      networkState.activePeerConnections.add(pc);
      startTelemetryIfNeeded();

      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
          networkState.activePeerConnections.delete(pc);
          stopTelemetryIfIdle();
        }
        updateActiveCallBanner();
      });
      pc.addEventListener('iceconnectionstatechange', () => {
        updateActiveCallBanner();
      });

      const origAddTrack = pc.addTrack.bind(pc);
      pc.addTrack = function (track, ...streams) {
        const sender = origAddTrack(track, ...streams);
        if (track && track.kind === 'video') {
          networkState.activeSenders.add(sender);
          applyBitrateToSender(sender, networkState.currentTier);
        }
        return sender;
      };

      if (typeof pc.addTransceiver === 'function') {
        const origAddTransceiver = pc.addTransceiver.bind(pc);
        pc.addTransceiver = function (trackOrKind, init) {
          const transceiver = origAddTransceiver(trackOrKind, init);
          if (transceiver && transceiver.sender && ((typeof trackOrKind === 'string' && trackOrKind === 'video') || (trackOrKind && trackOrKind.kind === 'video'))) {
            networkState.activeSenders.add(transceiver.sender);
            applyBitrateToSender(transceiver.sender, networkState.currentTier);
          }
          return transceiver;
        };
      }

      return pc;
    };
    window.RTCPeerConnection.prototype = OrigRTCPeerConnection.prototype;
  }

  // A shared screen must stay readable, so it never gets the camera's lowest limits.
  const SCREEN_SHARE_BITRATE = { '720p': 2500000, '480p': 1200000, '360p': 600000, 'audio-only': 250000 };

  function isScreenShareTrack(track) {
    if (!track) return false;
    try {
      if (track.getSettings && track.getSettings().displaySurface) return true;
    } catch (_) {}
    return track.contentHint === 'detail' || track.contentHint === 'text';
  }

  const appliedCaps = new WeakMap(); // sender -> bits per second really in effect

  async function applyBitrateToSender(sender, tierKey) {
    if (!sender || typeof sender.getParameters !== 'function') return;
    const profile = QUALITY_PROFILES[tierKey] || QUALITY_PROFILES['720p'];
    const cap = isScreenShareTrack(sender.track)
      ? (SCREEN_SHARE_BITRATE[tierKey] || SCREEN_SHARE_BITRATE['720p'])
      : profile.maxBitrate;
    if (appliedCaps.get(sender) === cap) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) return; // not negotiated yet, retried on the next poll
      params.encodings.forEach((enc) => { enc.maxBitrate = cap; });
      await sender.setParameters(params);
      appliedCaps.set(sender, cap);
    } catch (_) {
      appliedCaps.delete(sender);
    }
  }

  // Runs on every poll: picks up new or replaced tracks and retries limits the browser refused.
  async function updateAllSendersBitrate(tierKey) {
    await Promise.all(Array.from(networkState.activeSenders, (sender) => applyBitrateToSender(sender, tierKey)));
    networkState.limitNotApplied = Array.from(networkState.activeSenders).some((sender) =>
      sender.track && sender.track.readyState === 'live' &&
      sender.transport && sender.transport.state === 'connected' && !appliedCaps.has(sender));
  }

  const networkGuardian = createNetworkGuardian();

  function evaluateAndApplyAdaptiveNetwork(rtt, lossPct, bwe) {
    // Without a call there is nothing to measure; do not let settings changes count as samples.
    const measuring = networkState.activePeerConnections.size > 0;
    if (!networkState.meteredMode && networkState.bandwidthMode !== 'auto') {
      applyQualityTier(networkState.bandwidthMode);
      return;
    }
    if (!networkState.meteredMode && !networkState.guardianEnabled) {
      applyQualityTier('720p');
      return;
    }
    // Metered Hotspot Mode never goes above 360p.
    const ceiling = networkState.meteredMode ? '360p' : '720p';
    if (!measuring) {
      networkGuardian.reset();
      applyQualityTier(ceiling);
      return;
    }
    const verdict = networkGuardian.sample({ rtt, loss: lossPct, bwe, limited: networkState.bandwidthLimited }, ceiling);
    networkState.networkQuality = verdict.quality;
    applyQualityTier(verdict.tier);
  }

  function applyQualityTier(tierKey) {
    if (!QUALITY_PROFILES[tierKey]) tierKey = '720p';
    const tierChanged = networkState.currentTier !== tierKey;
    networkState.currentTier = tierKey;
    networkState.audioFirstEngaged = (tierKey === 'audio-only');

    if (tierChanged) {
      updateAllSendersBitrate(tierKey);
      // P2: Apply hardware-level camera resolution constraints to save USB/CPU load
      if (currentCameraContext && typeof currentCameraContext.applyHardwareConstraints === 'function') {
        currentCameraContext.applyHardwareConstraints(tierKey);
      }
      // P3: Resume render loop if stepping out of paused audio-only slate
      if (currentCameraContext && typeof currentCameraContext.resumeRender === 'function') {
        currentCameraContext.resumeRender();
      }
      updateStudioPillNetworkBadge();
      updateActiveCallBanner();
      updateNetworkDashboardUI();
      syncSelfViewMirrorState();
      syncLowHwSlateSwap();
    }
  }

  async function pollWebRtcTelemetry() {
    if (networkState.activePeerConnections.size === 0) {
      stopTelemetryIfIdle();
      return;
    }

    let maxRtt = 0;
    let maxLoss = 0;
    let estimatedBps = 0;
    let bandwidthLimited = false;

    for (const pc of networkState.activePeerConnections) {
      try {
        if (pc.connectionState === 'closed') {
          networkState.activePeerConnections.delete(pc);
          continue;
        }
        const stats = await pc.getStats();
        stats.forEach((report) => {
          // Only the path in use: idle backup paths keep old, misleading delay values.
          if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated !== false) {
            if (typeof report.currentRoundTripTime === 'number') {
              const rttMs = Math.round(report.currentRoundTripTime * 1000);
              if (rttMs > maxRtt) maxRtt = rttMs;
            }
            if (typeof report.availableOutgoingBitrate === 'number') {
              estimatedBps = Math.max(estimatedBps, report.availableOutgoingBitrate);
            }
          }
          if (report.type === 'outbound-rtp' && report.kind === 'video' && report.qualityLimitationReason === 'bandwidth') {
            bandwidthLimited = true;
          }
          if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
            if (typeof report.fractionLost === 'number') {
              const lossPct = Math.round(report.fractionLost * 100);
              if (lossPct > maxLoss) maxLoss = lossPct;
            }
          }
        });
      } catch (_) {}
    }

    if (networkState.activePeerConnections.size === 0) {
      stopTelemetryIfIdle();
      return;
    }

    networkState.currentRtt = maxRtt;
    networkState.currentLoss = maxLoss;
    networkState.currentBitrate = estimatedBps;
    networkState.bandwidthLimited = bandwidthLimited;

    // F1: Accumulate estimated MB saved when below 720p (2.0 Mbps)
    const activeProfile = QUALITY_PROFILES[networkState.currentTier] || QUALITY_PROFILES['720p'];
    if (activeProfile.maxBitrate < 2000000) {
      networkState.bytesSaved += ((2000000 - activeProfile.maxBitrate) / 8) * 2.5;
    }

    evaluateAndApplyAdaptiveNetwork(maxRtt, maxLoss, estimatedBps);
    await updateAllSendersBitrate(networkState.currentTier);
    updateNetworkDashboardUI();
  }

  // -------------------------------------------------------------
  // 3. Audio Noise Gate & Push-to-Talk Processor (F3)
  // -------------------------------------------------------------
  function processMicrophoneTracks(rawAudioTracks) {
    if (!rawAudioTracks || rawAudioTracks.length === 0) return rawAudioTracks;
    if (!studioState.noiseGateEnabled && !studioState.pushToTalkEnabled) {
      return rawAudioTracks;
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return rawAudioTracks;

      const audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(new MediaStream([rawAudioTracks[0]]));

      // High-pass filter removes low-frequency AC/fan/desk rumble (< 90 Hz)
      const highpass = audioCtx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 90;

      // Compressor smooths loud spikes and acts as gentle office noise control
      const compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -36;
      compressor.knee.value = 24;
      compressor.ratio.value = 6;

      const gainNode = audioCtx.createGain();
      gainNode.gain.value = studioState.pushToTalkEnabled ? (studioState.pttActive ? 1.0 : 0.0) : 1.0;

      const dest = audioCtx.createMediaStreamDestination();
      source.connect(highpass);
      highpass.connect(compressor);
      compressor.connect(gainNode);
      gainNode.connect(dest);

      const ctrl = {
        updateGain: () => {
          if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
          gainNode.gain.setTargetAtTime(
            studioState.pushToTalkEnabled ? (studioState.pttActive ? 1.0 : 0.0) : 1.0,
            audioCtx.currentTime,
            0.02
          );
        },
        cleanup: () => {
          activeAudioCtrls.delete(ctrl);
          if (currentAudioContextCtrl === ctrl) currentAudioContextCtrl = null;
          try { source.disconnect(); } catch (_) {}
          try { audioCtx.close(); } catch (_) {}
          rawAudioTracks.forEach((t) => { try { if (t.readyState !== 'ended') t.stop(); } catch (_) {} });
        }
      };

      activeAudioCtrls.add(ctrl);
      currentAudioContextCtrl = ctrl;

      const processedTrack = dest.stream.getAudioTracks()[0];
      const origAudioStop = processedTrack.stop.bind(processedTrack);
      processedTrack.stop = () => {
        ctrl.cleanup();
        origAudioStop();
      };
      processedTrack.addEventListener('ended', ctrl.cleanup);
      return [processedTrack];
    } catch (_) {
      return rawAudioTracks;
    }
  }

  // -------------------------------------------------------------
  // 4. Virtual Camera Hook (P1 Pass-Through, P2 Constraints, P3 Pause)
  // -------------------------------------------------------------
  const MediaDevicesProto = typeof MediaDevices !== 'undefined' ? MediaDevices.prototype : null;
  const origGetUserMedia = MediaDevicesProto?.getUserMedia || (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices));

  if (origGetUserMedia) {
    const customGetUserMedia = async function (constraints) {
      const hasVideoRequest = constraints && constraints.video;
      const hasAudioRequest = constraints && constraints.audio;

      if (!hasVideoRequest) {
        const audioStream = await origGetUserMedia.call(this || navigator.mediaDevices, constraints);
        if (hasAudioRequest && (studioState.noiseGateEnabled || studioState.pushToTalkEnabled)) {
          const processed = processMicrophoneTracks(audioStream.getAudioTracks());
          return registerStream(new MediaStream(processed));
        }
        return registerStream(audioStream);
      }

      const openCamera = () => origGetUserMedia.call(this || navigator.mediaDevices, constraints);
      const rawStream = await openCamera().catch(async (err) => {
        // The camera may still be closing after its last use (or another app just released it).
        if (!err || !['NotReadableError', 'AbortError'].includes(err.name)) throw err;
        console.warn(`[Teamux Camera] ${err.name}: ${err.message}. Trying once more.`);
        await new Promise((resolve) => setTimeout(resolve, 800));
        return openCamera();
      });
      const rawVideoTrack = rawStream.getVideoTracks()[0];
      if (!rawVideoTrack) return registerStream(rawStream);

      const processedAudioTracks = processMicrophoneTracks(rawStream.getAudioTracks());

      // P1: Zero-Overhead Pass-Through in Low-Hardware Mode when no visual effects are active
      if (runtimeConfig.lowHardwareMode && !hasAnyStudioVisualEffect() && networkState.currentTier !== 'audio-only') {
        const profile = QUALITY_PROFILES[networkState.currentTier] || QUALITY_PROFILES['720p'];
        if (profile.id !== '720p') {
          rawVideoTrack.applyConstraints({
            width: { ideal: profile.width },
            height: { ideal: profile.height },
            frameRate: { ideal: profile.fps }
          }).catch(() => {});
        }
        lowHwRawVideoTrack = rawVideoTrack;
        rawVideoTrack.addEventListener('ended', () => {
          if (lowHwRawVideoTrack === rawVideoTrack) {
            lowHwRawVideoTrack = null;
            cleanupLowHwSlate();
          }
        });
        const passStream = new MediaStream([rawVideoTrack, ...processedAudioTracks]);
        studioState.activeVideoStream = passStream;
        showStudioWidget();
        return registerStream(passStream);
      }

      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = new MediaStream([rawVideoTrack]);
      try { await video.play(); } catch (_) {}

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { alpha: false });
      const initProfile = QUALITY_PROFILES[networkState.currentTier] || QUALITY_PROFILES['720p'];
      canvas.width = Math.min(initProfile.width, rawVideoTrack.getSettings()?.width || 1280);
      canvas.height = Math.min(initProfile.height, rawVideoTrack.getSettings()?.height || 720);

      let cachedVignette = null;
      let vignetteW = 0;
      let vignetteH = 0;
      let cachedBrbBg = null;
      let brbCacheW = 0;
      let brbCacheH = 0;
      let cachedAudioBg = null;
      let audioCacheW = 0;
      let audioCacheH = 0;
      let isRunning = true;
      let isFrameProcessing = false;
      let frameHandle = null;
      let lastRenderTime = 0;

      let slateKeepAliveTimer = null;

      const scheduleNextFrame = () => {
        if (!isRunning) return;
        if (typeof video.requestVideoFrameCallback === 'function') {
          frameHandle = video.requestVideoFrameCallback(processFrame);
        } else {
          frameHandle = requestAnimationFrame(processFrame);
        }
      };

      const scheduleSlateKeepAlive = () => {
        if (!isRunning || slateKeepAliveTimer !== null) return;
        // ~8 FPS smooth keep-alive prevents Teams WebRTC from marking the camera as disabled/starved
        slateKeepAliveTimer = setTimeout(() => {
          slateKeepAliveTimer = null;
          if (isRunning) processFrame();
        }, 125);
      };

      const cleanup = () => {
        if (!isRunning) return;
        isRunning = false;
        activeCameraContexts.delete(cameraCtx);
        if (slateKeepAliveTimer !== null) {
          clearTimeout(slateKeepAliveTimer);
          slateKeepAliveTimer = null;
        }
        if (frameHandle !== null) {
          if (typeof video.cancelVideoFrameCallback === 'function') {
            try { video.cancelVideoFrameCallback(frameHandle); } catch (_) {}
          } else {
            try { cancelAnimationFrame(frameHandle); } catch (_) {}
          }
          frameHandle = null;
        }
        rawStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        video.srcObject = null;
        if (currentCameraContext === cameraCtx) currentCameraContext = null;
      };

      const cameraCtx = {
        cleanup,
        applyHardwareConstraints: (tierKey) => {
          const prof = QUALITY_PROFILES[tierKey] || QUALITY_PROFILES['720p'];
          if (rawVideoTrack.readyState === 'live' && prof.id !== 'audio-only') {
            rawVideoTrack.applyConstraints({
              width: { ideal: prof.width },
              height: { ideal: prof.height },
              frameRate: { ideal: prof.fps }
            }).catch(() => {});
          }
        },
        resumeRender: () => {
          if (!isRunning) return;
          if (slateKeepAliveTimer !== null) {
            clearTimeout(slateKeepAliveTimer);
            slateKeepAliveTimer = null;
          }
          if (frameHandle === null) {
            scheduleNextFrame();
          }
        }
      };
      activeCameraContexts.add(cameraCtx);
      currentCameraContext = cameraCtx;

      const drawAudioFirstSlate = () => {
        const w = canvas.width;
        const h = canvas.height;
        if (!cachedAudioBg || audioCacheW !== w || audioCacheH !== h) {
          cachedAudioBg = document.createElement('canvas');
          cachedAudioBg.width = w;
          cachedAudioBg.height = h;
          audioCacheW = w;
          audioCacheH = h;
          renderAudioFirstStaticToCanvas(cachedAudioBg, cachedAudioBg.getContext('2d', { alpha: false }));
        }
        const pulse = 0.55 + 0.45 * Math.sin(performance.now() / 400);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.filter = 'none';
        ctx.globalAlpha = 1.0;
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(cachedAudioBg, 0, 0);

        ctx.fillStyle = `rgba(239, 68, 68, ${pulse.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(w / 2 - 142, h / 2 - 21, 6, 0, Math.PI * 2);
        ctx.fill();
      };

      const drawBeRightBackSlate = () => {
        const w = canvas.width;
        const h = canvas.height;
        const t = performance.now() / 1000;
        if (!cachedBrbBg || brbCacheW !== w || brbCacheH !== h) {
          cachedBrbBg = document.createElement('canvas');
          cachedBrbBg.width = w;
          cachedBrbBg.height = h;
          brbCacheW = w;
          brbCacheH = h;
          renderSlateCardToCanvas(cachedBrbBg, cachedBrbBg.getContext('2d', { alpha: false }));
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.filter = 'none';
        ctx.globalAlpha = 1.0;
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(cachedBrbBg, 0, 0);

        const cardH = Math.min(h * 0.68, 250);
        const cardY = (h - cardH) / 2;
        const activeDot = Math.floor(t * 2.5) % 3;
        const pulse = 0.55 + 0.45 * Math.sin(t * 4.0);
        const dotColors = ['#38bdf8', '#c084fc', '#f472b6'];
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          const radiusDot = i === activeDot ? 4.5 + pulse * 1.5 : 3.5;
          ctx.arc(w / 2 - 18 + i * 18, cardY + cardH * 0.84, radiusDot, 0, Math.PI * 2);
          ctx.fillStyle = i === activeDot ? dotColors[i] : 'rgba(148, 163, 184, 0.45)';
          ctx.fill();
        }
        if (video.paused && rawVideoTrack.readyState === 'live') {
          video.play().catch(() => {});
        }
      };

      const processFrame = () => {
        frameHandle = null;
        if (!isRunning) return;

        // Keep-alive ~8 FPS frames during Audio-First or Be Right Back so Teams never flags camera as disabled
        if (networkState.currentTier === 'audio-only') {
          drawAudioFirstSlate();
          scheduleSlateKeepAlive();
          return;
        }
        if (studioState.awaySlateActive) {
          drawBeRightBackSlate();
          scheduleSlateKeepAlive();
          return;
        }

        scheduleNextFrame();

        const profile = QUALITY_PROFILES[networkState.currentTier] || QUALITY_PROFILES['720p'];
        const now = performance.now();
        const minInterval = 1000 / (profile.fps || 30);
        if (now - lastRenderTime < minInterval - 3) return;

        if (isFrameProcessing || video.readyState < 2 || !rawVideoTrack.enabled || rawVideoTrack.readyState === 'ended') {
          return;
        }

        isFrameProcessing = true;
        lastRenderTime = now;
        try {
          const targetW = Math.min(profile.width, video.videoWidth || 1280);
          const targetH = Math.min(profile.height, video.videoHeight || 720);
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
            cachedVignette = null;
          }

          const hasTone = studioState.grayscaleEnabled || studioState.contrast !== 100 ||
                          studioState.saturation !== 100 || studioState.shadows !== 0 || studioState.ambience !== 0;
          const isProcessingActive = (studioState.beautyEnabled || hasTone || studioState.studioLightEnabled || studioState.vignetteEnabled) && !studioState.isComparing;

          ctx.save();
          if (studioState.mirrorCamera && !studioState.isComparing) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
          }

          if (isProcessingActive) {
            ctx.filter = getCachedFilterString();
            ctx.globalAlpha = 1.0;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            if (studioState.beautyEnabled && !runtimeConfig.lowHardwareMode) {
              const levelNorm = studioState.beautyLevel / 100;
              const blurRadius = Math.max(2, Math.round(levelNorm * 6));
              const overlayAlpha = Math.min(0.50, 0.15 + (levelNorm * 0.35));
              ctx.filter = `blur(${blurRadius}px)`;
              ctx.globalAlpha = overlayAlpha;
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            }

            ctx.restore();
            ctx.save();

            if (studioState.shadows > 10 && !studioState.grayscaleEnabled) {
              ctx.filter = 'none';
              ctx.globalCompositeOperation = 'screen';
              ctx.fillStyle = `rgba(180, 195, 215, ${(studioState.shadows / 100) * 0.14})`;
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.globalCompositeOperation = 'source-over';
            }

            if (studioState.ambience > 20 && !studioState.grayscaleEnabled) {
              ctx.filter = 'none';
              ctx.globalCompositeOperation = 'soft-light';
              ctx.fillStyle = `rgba(255, 232, 204, ${(studioState.ambience / 100) * 0.22})`;
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.globalCompositeOperation = 'source-over';
            }

            if (studioState.vignetteEnabled) {
              ctx.filter = 'none';
              ctx.globalCompositeOperation = 'source-over';
              if (!cachedVignette || vignetteW !== canvas.width || vignetteH !== canvas.height) {
                vignetteW = canvas.width;
                vignetteH = canvas.height;
                cachedVignette = ctx.createRadialGradient(
                  vignetteW / 2, vignetteH / 2, Math.min(vignetteW, vignetteH) * 0.35,
                  vignetteW / 2, vignetteH / 2, Math.max(vignetteW, vignetteH) * 0.75
                );
                cachedVignette.addColorStop(0, 'rgba(0,0,0,0)');
                cachedVignette.addColorStop(1, 'rgba(0,0,0,0.50)');
              }
              ctx.fillStyle = cachedVignette;
              ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
          } else {
            ctx.filter = 'none';
            ctx.globalAlpha = 1.0;
            ctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            if (studioState.isComparing) {
              ctx.restore();
              ctx.save();
              ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
              ctx.fillRect(16, 16, 170, 36);
              ctx.font = 'bold 14px sans-serif';
              ctx.fillStyle = '#38bdf8';
              ctx.fillText('👁️ RAW ORIGINAL', 32, 40);
            }
          }
          ctx.restore();
        } catch (_) {
          try {
            ctx.filter = 'none';
            ctx.globalAlpha = 1.0;
            ctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          } catch (_) {}
        } finally {
          isFrameProcessing = false;
        }
      };

      scheduleNextFrame();

      const virtualStream = canvas.captureStream(initProfile.fps || 30);
      const virtualVideoTrack = virtualStream.getVideoTracks()[0];
      const origTrackStop = virtualVideoTrack.stop.bind(virtualVideoTrack);
      virtualVideoTrack.stop = () => {
        cleanup();
        origTrackStop();
      };
      virtualVideoTrack.addEventListener('ended', cleanup);

      const outputStream = new MediaStream([virtualVideoTrack, ...processedAudioTracks]);
      studioState.activeVideoStream = outputStream;
      showStudioWidget();
      return registerStream(outputStream);
    };

    if (MediaDevicesProto) MediaDevicesProto.getUserMedia = customGetUserMedia;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) navigator.mediaDevices.getUserMedia = customGetUserMedia;
  }

  const origGetDisplayMedia = MediaDevicesProto?.getDisplayMedia || (typeof navigator !== 'undefined' && navigator.mediaDevices?.getDisplayMedia?.bind(navigator.mediaDevices));
  if (origGetDisplayMedia) {
    const customGetDisplayMedia = async function (...args) {
      const stream = await origGetDisplayMedia.apply(this || navigator.mediaDevices, args);
      return registerStream(stream);
    };
    if (MediaDevicesProto) MediaDevicesProto.getDisplayMedia = customGetDisplayMedia;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) navigator.mediaDevices.getDisplayMedia = customGetDisplayMedia;
  }

  // -------------------------------------------------------------
  // 5. In-Meeting Floating Studio UI & Loud Ringtone (F6)
  // -------------------------------------------------------------
  function injectStudioUI() {
    if (document.getElementById('teamux-studio-widget')) return;

    const style = document.createElement('style');
    style.id = 'teamux-studio-styles';
    style.textContent = `
      #teamux-studio-widget { position:fixed!important; bottom:24px!important; right:24px!important; z-index:2147483647!important; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; user-select:none; }
      .teamux-studio-card { display:none; background:rgba(24,24,28,0.96); backdrop-filter:blur(16px); border:1px solid rgba(99,102,241,0.45); border-radius:12px; width:330px; box-shadow:0 12px 32px rgba(0,0,0,0.65); color:#f4f4f5; overflow:hidden; flex-direction:column; }
      .teamux-studio-header { padding:10px 14px; background:rgba(36,36,42,0.95); border-bottom:1px solid rgba(63,63,70,0.5); display:flex; align-items:center; justify-content:space-between; }
      .teamux-studio-title { font-size:13px; font-weight:600; display:flex; align-items:center; gap:6px; color:#c7d2fe; }
      .teamux-studio-btn-min { background:none; border:none; color:#a1a1aa; cursor:pointer; font-size:16px; padding:2px 6px; border-radius:4px; }
      .teamux-studio-btn-min:hover { background:rgba(255,255,255,0.1); color:white; }
      .teamux-studio-tabs { display:flex; background:rgba(30,30,36,0.85); border-bottom:1px solid rgba(63,63,70,0.5); }
      .teamux-studio-tab { flex:1; padding:8px 5px; font-size:11px; font-weight:600; text-align:center; background:transparent; border:none; color:#a1a1aa; cursor:pointer; border-bottom:2px solid transparent; white-space:nowrap; }
      .teamux-studio-tab.active { color:#818cf8; border-bottom-color:#6366f1; background:rgba(99,102,241,0.08); }
      .teamux-studio-body { padding:12px 14px; display:flex; flex-direction:column; gap:10px; max-height:460px; overflow-y:auto; }
      .teamux-tab-pane { display:flex; flex-direction:column; gap:9px; }
      .teamux-tab-pane.hidden { display:none; }
      .teamux-toggle-row { display:flex; align-items:center; justify-content:space-between; font-size:12.5px; }
      .teamux-switch { position:relative; display:inline-block; width:40px; height:21px; flex-shrink:0; }
      .teamux-switch input { opacity:0; width:0; height:0; }
      .teamux-slider { position:absolute; cursor:pointer; top:0; left:0; right:0; bottom:0; background-color:#3f3f46; transition:.2s; border-radius:21px; }
      .teamux-slider:before { position:absolute; content:""; height:15px; width:15px; left:3px; bottom:3px; background-color:white; transition:.2s; border-radius:50%; }
      input:checked + .teamux-slider { background-color:#6366f1; }
      input:checked + .teamux-slider:before { transform:translateX(19px); }
      .teamux-range-group { display:flex; flex-direction:column; gap:4px; }
      .teamux-range-label { font-size:12px; color:#a1a1aa; display:flex; justify-content:space-between; }
      .teamux-range-input { width:100%; height:5px; border-radius:5px; background:#3f3f46; accent-color:#6366f1; cursor:pointer; }
      .teamux-btn-compare { background:#27272a; border:1px solid #3f3f46; color:#e4e4e7; padding:7px 12px; border-radius:6px; font-size:12px; font-weight:500; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:6px; }
      .teamux-btn-compare.active { background:#4338ca; border-color:#6366f1; color:white; }
      .teamux-btn-reset { background:#1f1f23; border:1px solid #3f3f46; color:#a1a1aa; padding:6px 12px; border-radius:6px; font-size:11px; cursor:pointer; text-align:center; }
      .teamux-divider { border-top:1px solid rgba(63,63,70,0.5); margin:2px 0; padding-top:7px; font-size:11px; font-weight:600; color:#818cf8; }
      .teamux-theme-list { display:flex; flex-direction:column; gap:6px; max-height:270px; overflow-y:auto; padding-right:4px; }
      .teamux-theme-card { display:flex; align-items:center; justify-content:space-between; padding:7px 10px; background:rgba(36,36,42,0.7); border:1px solid rgba(63,63,70,0.5); border-radius:8px; cursor:pointer; }
      .teamux-theme-card.active { background:rgba(99,102,241,0.18); border-color:#818cf8; }
      .teamux-theme-card-title { font-size:12px; font-weight:600; color:#f4f4f5; display:flex; align-items:center; gap:5px; }
      .teamux-theme-card-desc { font-size:10px; color:#a1a1aa; }
      .teamux-theme-swatches { display:flex; gap:4px; }
      .teamux-swatch-dot { width:12px; height:12px; border-radius:50%; border:1px solid rgba(255,255,255,0.25); }
      .teamux-theme-badge { font-size:9px; font-weight:700; padding:1px 5px; border-radius:10px; background:#4f46e5; color:#fff; margin-left:3px; }
      .teamux-studio-pill { display:flex; background:rgba(30,27,75,0.94); border:1px solid #818cf8; color:#fff; padding:8px 14px; border-radius:24px; align-items:center; gap:6px; cursor:pointer; box-shadow:0 4px 16px rgba(0,0,0,0.5); font-size:13px; font-weight:600; }
      .teamux-lock-now { display:flex; align-items:center; gap:6px; margin:0 0 8px auto; padding:8px 14px; border-radius:24px; cursor:pointer; background:rgba(24,24,28,0.94); border:1px solid #71717a; color:#fff; box-shadow:0 4px 16px rgba(0,0,0,0.5); font-family:inherit; font-size:13px; font-weight:600; line-height:1.2; }
      .teamux-lock-now:hover { background:#3f3f46; }
      .teamux-lock-now:focus-visible { outline:2px solid #a5b4fc; outline-offset:2px; }
      .teamux-hint-box { font-size:11px; color:#94a3b8; background:rgba(30,41,59,0.5); border:1px solid rgba(51,65,85,0.6); border-radius:6px; padding:6px 8px; line-height:1.35; }
      .teamux-select { width:100%; background:#24242a; border:1px solid #3f3f46; color:#f4f4f5; padding:6px 10px; border-radius:6px; font-size:12px; cursor:pointer; }
      .teamux-network-dashboard { background:rgba(24,24,27,0.75); border:1px solid rgba(63,63,70,0.5); border-radius:8px; padding:9px; display:flex; flex-direction:column; gap:7px; }
      .teamux-net-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .teamux-net-stat { background:rgba(39,39,42,0.6); padding:5px 8px; border-radius:6px; border:1px solid rgba(63,63,70,0.35); }
      .teamux-net-label { font-size:10px; color:#a1a1aa; }
      .teamux-net-val { font-size:12.5px; font-weight:600; color:#f4f4f5; }
      .teamux-status-badge { font-size:10px; font-weight:700; padding:2px 7px; border-radius:10px; color:white; }
      .teamux-status-good { background:#16a34a; } .teamux-status-moderate { background:#d97706; } .teamux-status-poor { background:#ea580c; } .teamux-status-critical { background:#dc2626; }
      .teamux-pill-net-badge { font-size:10px; font-weight:700; padding:1px 6px; border-radius:8px; background:rgba(255,255,255,0.15); color:#e0e7ff; }
      #teamux-call-banner { display:none; position:fixed!important; top:14px!important; left:50%!important; transform:translateX(-50%)!important; z-index:2147483646!important; background:rgba(15,23,42,0.94); border:1px solid #22c55e; box-shadow:0 8px 24px rgba(0,0,0,0.5); border-radius:30px; padding:8px 18px; color:white; font-size:13px; font-weight:500; align-items:center; gap:12px; cursor:pointer; }
    `;
    document.head.appendChild(style);

    function createToggleRow(labelText, switchId, isChecked) {
      const row = document.createElement('div');
      row.className = 'teamux-toggle-row';
      const span = document.createElement('span');
      span.textContent = labelText;
      const label = document.createElement('label');
      label.className = 'teamux-switch';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = switchId;
      input.checked = !!isChecked;
      const slider = document.createElement('span');
      slider.className = 'teamux-slider';
      label.appendChild(input);
      label.appendChild(slider);
      row.appendChild(span);
      row.appendChild(label);
      return row;
    }

    function createRangeGroup(labelText, inputId, valId, min, max, val, unit) {
      const group = document.createElement('div');
      group.className = 'teamux-range-group';
      group.id = `${inputId}-group`;
      const labelRow = document.createElement('div');
      labelRow.className = 'teamux-range-label';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = labelText;
      const valSpan = document.createElement('span');
      valSpan.id = valId;
      valSpan.textContent = `${unit === '+/-' && val > 0 ? '+' : ''}${val}${unit === '+/-' ? '' : unit}`;
      labelRow.appendChild(nameSpan);
      labelRow.appendChild(valSpan);
      const rangeInput = document.createElement('input');
      rangeInput.type = 'range';
      rangeInput.id = inputId;
      rangeInput.className = 'teamux-range-input';
      rangeInput.min = String(min);
      rangeInput.max = String(max);
      rangeInput.value = String(val);
      group.appendChild(labelRow);
      group.appendChild(rangeInput);
      return { group, rangeInput, valSpan };
    }

    const container = document.createElement('div');
    container.id = 'teamux-studio-widget';

    const card = document.createElement('div');
    card.id = 'teamux-studio-card';
    card.className = 'teamux-studio-card';

    const header = document.createElement('div');
    header.className = 'teamux-studio-header';
    const title = document.createElement('div');
    title.className = 'teamux-studio-title';
    title.textContent = '✨ Teamux Studio';
    const minBtn = document.createElement('button');
    minBtn.className = 'teamux-studio-btn-min';
    minBtn.type = 'button';
    minBtn.textContent = '−';
    header.appendChild(title);
    header.appendChild(minBtn);
    card.appendChild(header);

    const tabsBar = document.createElement('div');
    tabsBar.className = 'teamux-studio-tabs';
    const tabRetouch = document.createElement('button');
    tabRetouch.className = `teamux-studio-tab ${studioState.activeTab === 'retouch' ? 'active' : ''}`;
    tabRetouch.type = 'button';
    tabRetouch.textContent = '✨ Retouch';
    const tabTone = document.createElement('button');
    tabTone.className = `teamux-studio-tab ${studioState.activeTab === 'tone' ? 'active' : ''}`;
    tabTone.type = 'button';
    tabTone.textContent = '🎨 Tone';
    const tabThemes = document.createElement('button');
    tabThemes.className = `teamux-studio-tab ${studioState.activeTab === 'themes' ? 'active' : ''}`;
    tabThemes.type = 'button';
    tabThemes.textContent = '🎭 Themes';
    const tabNetwork = document.createElement('button');
    tabNetwork.className = `teamux-studio-tab ${studioState.activeTab === 'network' ? 'active' : ''}`;
    tabNetwork.type = 'button';
    tabNetwork.textContent = '🌐 Network';
    tabsBar.appendChild(tabRetouch);
    tabsBar.appendChild(tabTone);
    tabsBar.appendChild(tabThemes);
    tabsBar.appendChild(tabNetwork);
    card.appendChild(tabsBar);

    const body = document.createElement('div');
    body.className = 'teamux-studio-body';

    // --- PANE 1: RETOUCH & MIC ---
    const paneRetouch = document.createElement('div');
    paneRetouch.className = `teamux-tab-pane ${studioState.activeTab === 'retouch' ? '' : 'hidden'}`;
    paneRetouch.appendChild(createToggleRow('Beauty Filter', 'teamux-toggle-beauty', studioState.beautyEnabled));
    const smoothGroup = createRangeGroup('Smoothness', 'teamux-range-level', 'teamux-level-val', 10, 100, studioState.beautyLevel, '%');
    if (!studioState.beautyEnabled) { smoothGroup.group.style.opacity = '0.4'; smoothGroup.group.style.pointerEvents = 'none'; }
    paneRetouch.appendChild(smoothGroup.group);
    paneRetouch.appendChild(createToggleRow('Studio Lighting', 'teamux-toggle-light', studioState.studioLightEnabled));
    paneRetouch.appendChild(createToggleRow('Portrait Focus (Vignette)', 'teamux-toggle-vignette', studioState.vignetteEnabled));
    paneRetouch.appendChild(createToggleRow('Mirror Camera (Flip)', 'teamux-toggle-mirror', studioState.mirrorCamera));
    paneRetouch.appendChild(createToggleRow('Be Right Back Screen (Ctrl+Shift+V)', 'teamux-toggle-away', studioState.awaySlateActive));
    const brbHint = document.createElement('div');
    brbHint.style.cssText = 'font-size:10px; color:#94a3b8; margin-top:-4px;';
    brbHint.textContent = '💡 Tip: Turn off Teams Background Blur so BRB text stays crisp.';
    paneRetouch.appendChild(brbHint);

    const micDivider = document.createElement('div');
    micDivider.className = 'teamux-divider';
    micDivider.textContent = '🎙️ Branch Office Mic Controls';
    paneRetouch.appendChild(micDivider);
    paneRetouch.appendChild(createToggleRow('Noise Filter (High-Pass 90Hz)', 'teamux-toggle-noisegate', studioState.noiseGateEnabled));
    paneRetouch.appendChild(createToggleRow('Push-to-Talk (Hold Ctrl+Space)', 'teamux-toggle-ptt', studioState.pushToTalkEnabled));
    body.appendChild(paneRetouch);

    // --- PANE 2: TONE ---
    const paneTone = document.createElement('div');
    paneTone.className = `teamux-tab-pane ${studioState.activeTab === 'tone' ? '' : 'hidden'}`;
    paneTone.appendChild(createToggleRow('Grayscale (Black & White)', 'teamux-toggle-grayscale', studioState.grayscaleEnabled));
    const contrastGroup = createRangeGroup('Contrast', 'teamux-range-contrast', 'teamux-contrast-val', 50, 150, studioState.contrast, '%');
    paneTone.appendChild(contrastGroup.group);
    const satGroup = createRangeGroup('Saturation', 'teamux-range-sat', 'teamux-sat-val', 0, 200, studioState.saturation, '%');
    if (studioState.grayscaleEnabled) { satGroup.group.style.opacity = '0.4'; satGroup.group.style.pointerEvents = 'none'; }
    paneTone.appendChild(satGroup.group);
    const shadowsGroup = createRangeGroup('Shadow Lift', 'teamux-range-shadows', 'teamux-shadows-val', -50, 50, studioState.shadows, '+/-');
    paneTone.appendChild(shadowsGroup.group);
    const ambienceGroup = createRangeGroup('Ambience (Warm Glow)', 'teamux-range-ambience', 'teamux-ambience-val', 0, 100, studioState.ambience, '%');
    paneTone.appendChild(ambienceGroup.group);
    const btnResetTone = document.createElement('button');
    btnResetTone.className = 'teamux-btn-reset';
    btnResetTone.type = 'button';
    btnResetTone.textContent = '↺ Reset Tone Adjustments';
    paneTone.appendChild(btnResetTone);
    body.appendChild(paneTone);

    // --- PANE 3: THEMES ---
    const paneThemes = document.createElement('div');
    paneThemes.className = `teamux-tab-pane ${studioState.activeTab === 'themes' ? '' : 'hidden'}`;
    const themeList = document.createElement('div');
    themeList.className = 'teamux-theme-list';
    const themeCards = [];

    function refreshThemeSelection(selectedKey) {
      applyTheme(selectedKey);
      themeCards.forEach(({ key, card: tc, titleRow, badge }) => {
        if (key === selectedKey) {
          tc.classList.add('active');
          if (!titleRow.contains(badge)) titleRow.appendChild(badge);
        } else {
          tc.classList.remove('active');
          if (titleRow.contains(badge)) titleRow.removeChild(badge);
        }
      });
    }

    Object.keys(THEMES).forEach((key) => {
      const t = THEMES[key];
      const isAct = currentTheme === key;
      const tCard = document.createElement('div');
      tCard.className = `teamux-theme-card ${isAct ? 'active' : ''}`;
      tCard.dataset.themeKey = key;
      const tInfo = document.createElement('div');
      const tTitleRow = document.createElement('div');
      tTitleRow.className = 'teamux-theme-card-title';
      tTitleRow.textContent = `${t.emoji} ${t.name}`;
      const tBadge = document.createElement('span');
      tBadge.className = 'teamux-theme-badge';
      tBadge.textContent = 'Active';
      if (isAct) tTitleRow.appendChild(tBadge);
      const tDesc = document.createElement('div');
      tDesc.className = 'teamux-theme-card-desc';
      tDesc.textContent = t.description;
      tInfo.appendChild(tTitleRow);
      tInfo.appendChild(tDesc);
      const tSwatches = document.createElement('div');
      tSwatches.className = 'teamux-theme-swatches';
      t.swatches.forEach((c) => {
        const dot = document.createElement('span');
        dot.className = 'teamux-swatch-dot';
        dot.style.backgroundColor = c;
        tSwatches.appendChild(dot);
      });
      tCard.appendChild(tInfo);
      tCard.appendChild(tSwatches);
      tCard.addEventListener('click', () => refreshThemeSelection(key));
      themeCards.push({ key, card: tCard, titleRow: tTitleRow, badge: tBadge });
      themeList.appendChild(tCard);
    });
    paneThemes.appendChild(themeList);
    body.appendChild(paneThemes);

    // --- PANE 4: NETWORK & METERED SAVER ---
    const paneNetwork = document.createElement('div');
    paneNetwork.className = `teamux-tab-pane ${studioState.activeTab === 'network' ? '' : 'hidden'}`;
    paneNetwork.appendChild(createToggleRow('Adaptive Guardian', 'teamux-toggle-guardian', networkState.guardianEnabled));
    paneNetwork.appendChild(createToggleRow('Metered Hotspot Mode (Cap 360p)', 'teamux-toggle-metered', networkState.meteredMode));

    const modeGroup = document.createElement('div');
    modeGroup.className = 'teamux-range-group';
    const modeLabel = document.createElement('div');
    modeLabel.className = 'teamux-range-label';
    modeLabel.textContent = 'Bandwidth Profile';
    const modeSelect = document.createElement('select');
    modeSelect.id = 'teamux-select-bandwidth';
    modeSelect.className = 'teamux-select';
    [
      { value: 'auto', label: 'Auto (Dynamic Guardian)' },
      { value: '720p', label: '720p Full HD (~2.0 Mbps)' },
      { value: '480p', label: '480p Balanced (~500 kbps)' },
      { value: '360p', label: '360p Eco Saver (~250 kbps)' },
      { value: 'audio-only', label: 'Audio-First Priority (~30 kbps)' }
    ].forEach((opt) => {
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.label;
      if (networkState.bandwidthMode === opt.value) el.selected = true;
      modeSelect.appendChild(el);
    });
    modeGroup.appendChild(modeLabel);
    modeGroup.appendChild(modeSelect);
    paneNetwork.appendChild(modeGroup);

    const dashboard = document.createElement('div');
    dashboard.className = 'teamux-network-dashboard';
    const dashTitle = document.createElement('div');
    dashTitle.style.cssText = 'font-size:11px; font-weight:600; color:#cbd5e1; display:flex; justify-content:space-between; align-items:center;';
    const dashTitleSpan = document.createElement('span');
    dashTitleSpan.textContent = 'Live WebRTC Telemetry';
    const dashStatusBadge = document.createElement('span');
    dashStatusBadge.id = 'teamux-net-badge-status';
    dashStatusBadge.className = 'teamux-status-badge teamux-status-good';
    dashStatusBadge.textContent = 'Optimal';
    dashTitle.appendChild(dashTitleSpan);
    dashTitle.appendChild(dashStatusBadge);

    const grid = document.createElement('div');
    grid.className = 'teamux-net-grid';
    const makeStat = (lbl, id, initVal) => {
      const box = document.createElement('div');
      box.className = 'teamux-net-stat';
      const l = document.createElement('div');
      l.className = 'teamux-net-label';
      l.textContent = lbl;
      const v = document.createElement('div');
      v.id = id;
      v.className = 'teamux-net-val';
      v.textContent = initVal;
      box.appendChild(l);
      box.appendChild(v);
      return box;
    };
    grid.appendChild(makeStat('Latency (RTT)', 'teamux-net-rtt', '0 ms'));
    grid.appendChild(makeStat('Packet Loss', 'teamux-net-loss', '0%'));
    grid.appendChild(makeStat('Active Stream', 'teamux-net-tier', '🚀 720p'));
    grid.appendChild(makeStat('Data Saved', 'teamux-net-saved', '0.0 MB'));
    dashboard.appendChild(dashTitle);
    dashboard.appendChild(grid);
    paneNetwork.appendChild(dashboard);
    body.appendChild(paneNetwork);

    const btnCompare = document.createElement('button');
    btnCompare.className = 'teamux-btn-compare';
    btnCompare.type = 'button';
    btnCompare.textContent = '👁️ Hold to Compare';
    btnCompare.style.display = (studioState.activeTab === 'themes' || studioState.activeTab === 'network') ? 'none' : 'flex';
    body.appendChild(btnCompare);

    card.appendChild(body);
    container.appendChild(card);

    const lockNowBtn = document.createElement('button');
    lockNowBtn.id = 'teamux-lock-now';
    lockNowBtn.className = 'teamux-lock-now';
    lockNowBtn.type = 'button';
    lockNowBtn.textContent = '🔒 Lock';
    lockNowBtn.title = 'Hide Teams while you are away (Ctrl+L). Calls keep running.';
    lockNowBtn.addEventListener('click', () => window.teamuxBridge?.lockNow());
    container.appendChild(lockNowBtn);

    const pill = document.createElement('div');
    pill.id = 'teamux-studio-pill';
    pill.className = 'teamux-studio-pill';
    const pillIcon = document.createElement('span');
    pillIcon.textContent = '✨';
    const pillText = document.createElement('span');
    pillText.textContent = 'Studio';
    const pillNetBadge = document.createElement('span');
    pillNetBadge.id = 'teamux-pill-net-badge';
    pillNetBadge.className = 'teamux-pill-net-badge';
    pillNetBadge.textContent = QUALITY_PROFILES[networkState.currentTier]?.badge || '720p';
    pill.appendChild(pillIcon);
    pill.appendChild(pillText);
    pill.appendChild(pillNetBadge);
    container.appendChild(pill);
    document.body.appendChild(container);

    // Call Recovery Banner
    const callBanner = document.createElement('div');
    callBanner.id = 'teamux-call-banner';
    const callText = document.createElement('span');
    callText.id = 'teamux-call-banner-text';
    callText.textContent = '🟢 Active Call in Progress';
    const callBtn = document.createElement('span');
    callBtn.textContent = 'RETURN TO MEETING';
    callBtn.style.cssText = 'background:#22c55e; color:#0f172a; font-weight:700; padding:2px 8px; border-radius:12px; font-size:11px;';
    callBanner.appendChild(callText);
    callBanner.appendChild(callBtn);
    document.body.appendChild(callBanner);
    callBanner.addEventListener('click', () => {
      // Minimize Studio card so it never covers Teams' bottom-right PIP window
      if (card && pill) {
        card.style.display = 'none';
        pill.style.display = 'flex';
      }

      // Delay slightly so mainWindow click finishes before focusing any pop-out meeting window
      setTimeout(() => window.teamuxBridge?.bringAllToFront(), 60);

      const collectRoots = (root, out = []) => {
        if (!root) return out;
        out.push(root);
        try {
          const all = root.querySelectorAll('*');
          for (const el of all) {
            if (el.shadowRoot) collectRoots(el.shadowRoot, out);
          }
        } catch (_) {}
        return out;
      };

      const findAndClickReturn = (rootDoc) => {
        if (!rootDoc) return false;
        const roots = collectRoots(rootDoc);
        const selectors = [
          '[data-tid="return-to-call-button"]',
          '[data-tid="calling-header-return-button"]',
          '[data-tid="calling-pip"]',
          '[data-tid*="calling-pip" i]',
          '[data-tid*="calling-mini" i]',
          '[data-tid*="pip-container" i]',
          '[data-tid*="call-status" i]',
          '[aria-label*="Return to call" i]',
          '[aria-label*="Back to call" i]',
          '[aria-label*="Return to meeting" i]',
          '[aria-label*="Tap to return" i]',
          '[aria-label*="Maximize call" i]',
          '[aria-label*="Resume call" i]',
          '[aria-label*="Ongoing call" i]'
        ];
        for (const r of roots) {
          for (const sel of selectors) {
            const el = r.querySelector(sel);
            if (el) { el.click(); return true; }
          }
          const btns = r.querySelectorAll('button, [role="button"]');
          for (const b of btns) {
            const txt = (b.textContent || '').trim();
            if (/^(return to call|back to call|return to meeting|tap to return)/i.test(txt)) {
              b.click();
              return true;
            }
          }
          // Detect Teams v2 floating PIP video box in corner
          const videos = r.querySelectorAll('video');
          for (const v of videos) {
            const rect = v.getBoundingClientRect();
            if (rect.width > 60 && rect.width < 460 && rect.height > 40 && rect.height < 360) {
              const target = v.closest('button, [role="button"], [tabindex]') || v.parentElement || v;
              target.click();
              return true;
            }
          }
        }
        return false;
      };

      let foundBtn = findAndClickReturn(document);
      if (!foundBtn) {
        const frames = document.querySelectorAll('iframe');
        for (const fr of frames) {
          try {
            if (findAndClickReturn(fr.contentDocument)) {
              foundBtn = true;
              break;
            }
          } catch (_) {}
        }
      }

      if (!foundBtn && window.history.length > 1) {
        window.history.back();
      }
    });


    // Tab switching
    const switchTab = (name, tabEl, paneEl, showCompare) => {
      [tabRetouch, tabTone, tabThemes, tabNetwork].forEach((t) => t.classList.remove('active'));
      [paneRetouch, paneTone, paneThemes, paneNetwork].forEach((p) => p.classList.add('hidden'));
      tabEl.classList.add('active');
      paneEl.classList.remove('hidden');
      btnCompare.style.display = showCompare ? 'flex' : 'none';
      studioState.activeTab = name;
      saveStudioSettings();
      if (name === 'network') updateNetworkDashboardUI();
    };
    tabRetouch.addEventListener('click', () => switchTab('retouch', tabRetouch, paneRetouch, true));
    tabTone.addEventListener('click', () => switchTab('tone', tabTone, paneTone, true));
    tabThemes.addEventListener('click', () => switchTab('themes', tabThemes, paneThemes, false));
    tabNetwork.addEventListener('click', () => switchTab('network', tabNetwork, paneNetwork, false));

    // Listeners: Retouch & Mic
    const toggleBeauty = container.querySelector('#teamux-toggle-beauty');
    const toggleLight = container.querySelector('#teamux-toggle-light');
    const toggleVignette = container.querySelector('#teamux-toggle-vignette');
    const toggleMirror = container.querySelector('#teamux-toggle-mirror');
    const toggleAway = container.querySelector('#teamux-toggle-away');
    const toggleNoise = container.querySelector('#teamux-toggle-noisegate');
    const togglePtt = container.querySelector('#teamux-toggle-ptt');

    toggleBeauty?.addEventListener('change', () => {
      studioState.beautyEnabled = toggleBeauty.checked;
      smoothGroup.group.style.opacity = studioState.beautyEnabled ? '1' : '0.4';
      smoothGroup.group.style.pointerEvents = studioState.beautyEnabled ? 'auto' : 'none';
      saveStudioSettings();
    });
    smoothGroup.rangeInput.addEventListener('input', () => {
      studioState.beautyLevel = parseInt(smoothGroup.rangeInput.value, 10);
      smoothGroup.valSpan.textContent = `${studioState.beautyLevel}%`;
      saveStudioSettings();
    });
    toggleLight?.addEventListener('change', () => { studioState.studioLightEnabled = toggleLight.checked; saveStudioSettings(); });
    toggleVignette?.addEventListener('change', () => { studioState.vignetteEnabled = toggleVignette.checked; saveStudioSettings(); });
    toggleMirror?.addEventListener('change', () => { studioState.mirrorCamera = toggleMirror.checked; saveStudioSettings(); });
    toggleAway?.addEventListener('change', () => {
      studioState.awaySlateActive = toggleAway.checked;
      syncSelfViewMirrorState();
      syncLowHwSlateSwap();
      if (!studioState.awaySlateActive && currentCameraContext) currentCameraContext.resumeRender();
    });
    toggleNoise?.addEventListener('change', () => { studioState.noiseGateEnabled = toggleNoise.checked; saveStudioSettings(); });
    togglePtt?.addEventListener('change', () => {
      studioState.pushToTalkEnabled = togglePtt.checked;
      saveStudioSettings();
      if (currentAudioContextCtrl) currentAudioContextCtrl.updateGain();
    });

    // Listeners: Tone
    const toggleGrayscale = container.querySelector('#teamux-toggle-grayscale');
    toggleGrayscale?.addEventListener('change', () => {
      studioState.grayscaleEnabled = toggleGrayscale.checked;
      satGroup.group.style.opacity = studioState.grayscaleEnabled ? '0.4' : '1';
      satGroup.group.style.pointerEvents = studioState.grayscaleEnabled ? 'none' : 'auto';
      saveStudioSettings();
    });
    contrastGroup.rangeInput.addEventListener('input', () => { studioState.contrast = parseInt(contrastGroup.rangeInput.value, 10); contrastGroup.valSpan.textContent = `${studioState.contrast}%`; saveStudioSettings(); });
    satGroup.rangeInput.addEventListener('input', () => { studioState.saturation = parseInt(satGroup.rangeInput.value, 10); satGroup.valSpan.textContent = `${studioState.saturation}%`; saveStudioSettings(); });
    shadowsGroup.rangeInput.addEventListener('input', () => { studioState.shadows = parseInt(shadowsGroup.rangeInput.value, 10); shadowsGroup.valSpan.textContent = `${studioState.shadows > 0 ? '+' : ''}${studioState.shadows}`; saveStudioSettings(); });
    ambienceGroup.rangeInput.addEventListener('input', () => { studioState.ambience = parseInt(ambienceGroup.rangeInput.value, 10); ambienceGroup.valSpan.textContent = `${studioState.ambience}%`; saveStudioSettings(); });
    btnResetTone.addEventListener('click', () => {
      studioState.grayscaleEnabled = false; studioState.contrast = 100; studioState.saturation = 100; studioState.shadows = 0; studioState.ambience = 0;
      if (toggleGrayscale) toggleGrayscale.checked = false;
      satGroup.group.style.opacity = '1'; satGroup.group.style.pointerEvents = 'auto';
      contrastGroup.rangeInput.value = '100'; contrastGroup.valSpan.textContent = '100%';
      satGroup.rangeInput.value = '100'; satGroup.valSpan.textContent = '100%';
      shadowsGroup.rangeInput.value = '0'; shadowsGroup.valSpan.textContent = '0';
      ambienceGroup.rangeInput.value = '0'; ambienceGroup.valSpan.textContent = '0%';
      saveStudioSettings();
    });

    // Listeners: Compare
    const startCompare = () => { studioState.isComparing = true; btnCompare.classList.add('active'); btnCompare.textContent = '👁️ Showing RAW Original'; };
    const stopCompare = () => { studioState.isComparing = false; btnCompare.classList.remove('active'); btnCompare.textContent = '👁️ Hold to Compare'; };
    btnCompare.addEventListener('mousedown', startCompare);
    btnCompare.addEventListener('touchstart', startCompare, { passive: true });
    window.addEventListener('mouseup', stopCompare);
    window.addEventListener('touchend', stopCompare);

    // Listeners: Network
    const toggleGuardian = container.querySelector('#teamux-toggle-guardian');
    const toggleMetered = container.querySelector('#teamux-toggle-metered');
    const selectBandwidth = container.querySelector('#teamux-select-bandwidth');
    toggleGuardian?.addEventListener('change', () => {
      networkState.guardianEnabled = toggleGuardian.checked;
      saveNetworkSettings();
      evaluateAndApplyAdaptiveNetwork(networkState.currentRtt, networkState.currentLoss, networkState.currentBitrate);
    });
    toggleMetered?.addEventListener('change', () => {
      networkState.meteredMode = toggleMetered.checked;
      saveNetworkSettings();
      evaluateAndApplyAdaptiveNetwork(networkState.currentRtt, networkState.currentLoss, networkState.currentBitrate);
    });
    selectBandwidth?.addEventListener('change', () => {
      networkState.bandwidthMode = selectBandwidth.value;
      saveNetworkSettings();
      evaluateAndApplyAdaptiveNetwork(networkState.currentRtt, networkState.currentLoss, networkState.currentBitrate);
    });

    minBtn.addEventListener('click', () => { card.style.display = 'none'; pill.style.display = 'flex'; });
    pill.addEventListener('click', () => { pill.style.display = 'none'; card.style.display = 'flex'; });
  }

  function showStudioWidget() {
    if (!isTopFrame) {
      window.teamuxBridge?.requestShowStudio();
      return;
    }
    const widget = document.getElementById('teamux-studio-widget');
    const card = document.getElementById('teamux-studio-card');
    const pill = document.getElementById('teamux-studio-pill');
    if (widget) widget.style.display = 'block';
    if (card && pill) { pill.style.display = 'none'; card.style.display = 'flex'; }
  }

  // The lock screen itself belongs to the main process (src/main/privacy-lock.js). The page is only
  // told, so it can stop its shortcuts and close a floating picture-in-picture window.
  function applyPrivacyLockState(state) {
    if (!state || typeof state !== 'object') return;
    runtimeConfig.isPrivacyLocked = Boolean(state.locked);
    if (runtimeConfig.isPrivacyLocked && document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => {});
    }
  }

  function updateStudioPillNetworkBadge() {
    if (!isTopFrame) return;
    const badge = document.getElementById('teamux-pill-net-badge');
    if (!badge) return;
    const profile = QUALITY_PROFILES[networkState.currentTier] || QUALITY_PROFILES['720p'];
    badge.textContent = profile.badge;
    badge.style.background = networkState.currentTier === 'audio-only' ? '#dc2626' : (networkState.currentTier === '360p' ? '#d97706' : 'rgba(255,255,255,0.15)');
  }

  let lastNetDashKey = '';
  function updateNetworkDashboardUI() {
    if (!isTopFrame) return;
    const rtt = networkState.currentRtt || 0;
    const loss = networkState.currentLoss || 0;
    const tier = networkState.currentTier;
    const savedMb = (networkState.bytesSaved / (1024 * 1024)).toFixed(1);
    const dashKey = `${rtt}|${loss}|${tier}|${savedMb}|${networkState.limitNotApplied}`;
    if (dashKey === lastNetDashKey) return;
    lastNetDashKey = dashKey;

    const rttEl = document.getElementById('teamux-net-rtt');
    const lossEl = document.getElementById('teamux-net-loss');
    const tierEl = document.getElementById('teamux-net-tier');
    const savedEl = document.getElementById('teamux-net-saved');
    const statusEl = document.getElementById('teamux-net-badge-status');

    if (rttEl) rttEl.textContent = `${rtt} ms`;
    if (lossEl) {
      lossEl.textContent = `${loss}%`;
      lossEl.style.color = loss > 5 ? '#f87171' : '#f4f4f5';
    }
    if (tierEl) {
      const prof = QUALITY_PROFILES[tier] || QUALITY_PROFILES['720p'];
      tierEl.textContent = `${prof.icon} ${prof.badge}`;
    }
    if (savedEl) {
      savedEl.textContent = `${savedMb} MB`;
    }
    if (statusEl) {
      statusEl.className = 'teamux-status-badge';
      if (networkState.limitNotApplied) { statusEl.classList.add('teamux-status-poor'); statusEl.textContent = 'Limit not applied'; }
      else if (tier === 'audio-only') { statusEl.classList.add('teamux-status-critical'); statusEl.textContent = 'Audio-First'; }
      else if (tier === '360p') { statusEl.classList.add('teamux-status-poor'); statusEl.textContent = 'Eco Saver'; }
      else if (tier === '480p') { statusEl.classList.add('teamux-status-moderate'); statusEl.textContent = 'Balanced'; }
      else { statusEl.classList.add('teamux-status-good'); statusEl.textContent = 'Optimal'; }
    }
  }

  let lastBannerStateKey = '';
  function updateActiveCallBanner() {
    const localActive = isLocalCallActive();
    if (localActive !== lastReportedLocalCall) {
      lastReportedLocalCall = localActive;
      window.teamuxBridge?.setCallActive(localActive);
    }

    if (!isTopFrame) return;
    const isCallActive = isCallInProgress();

    const banner = document.getElementById('teamux-call-banner');
    if (!banner) return;
    // Only show "RETURN TO MEETING" banner if a call is active AND user is away from main stage / in corner PIP
    const onMainStage = hasActiveCallDOM() && !hasReturnToCallPip();
    const shouldShowBanner = isCallActive && !onMainStage;
    const stateKey = `${shouldShowBanner}|${networkState.audioFirstEngaged}|${networkState.currentTier}`;
    if (stateKey === lastBannerStateKey) return;
    lastBannerStateKey = stateKey;

    banner.style.display = shouldShowBanner ? 'flex' : 'none';
    if (!shouldShowBanner) return;

    const callText = document.getElementById('teamux-call-banner-text');
    if (networkState.audioFirstEngaged || networkState.currentTier === 'audio-only') {
      banner.style.borderColor = '#ef4444';
      if (callText) callText.textContent = '🔴 Audio-First Protection Active (Low Bandwidth)';
    } else if (networkState.currentTier === '360p') {
      banner.style.borderColor = '#f59e0b';
      if (callText) callText.textContent = '⚠️ Eco Saver Active (Constrained Network)';
    } else {
      banner.style.borderColor = '#22c55e';
      if (callText) callText.textContent = '🟢 Active Call in Progress';
    }
  }

  // F6: Loud Office Ring Alert chime
  let lastRingTime = 0;
  function playLoudRingChime() {
    const now = Date.now();
    if (now - lastRingTime < 4500) return;
    lastRingTime = now;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [0, 0.22].forEach((delay, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = idx === 0 ? 784 : 1046.5;
        gain.gain.setValueAtTime(0.18, ctx.currentTime + delay);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.19);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + delay);
        osc.stop(ctx.currentTime + delay + 0.2);
      });
      setTimeout(() => ctx.close().catch(() => {}), 700);
    } catch (_) {}
  }

  const syncStudioUIFromState = () => {
    if (!isTopFrame || typeof document === 'undefined') return;
    const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = Boolean(val); };
    const setRng = (id, valId, val, unit) => {
      const el = document.getElementById(id);
      const vEl = document.getElementById(valId);
      if (el) el.value = String(val);
      if (vEl) vEl.textContent = `${unit === '+/-' && val > 0 ? '+' : ''}${val}${unit === '+/-' ? '' : unit}`;
    };
    setChk('teamux-toggle-beauty', studioState.beautyEnabled);
    setRng('teamux-range-level', 'teamux-level-val', studioState.beautyLevel, '%');
    setChk('teamux-toggle-light', studioState.studioLightEnabled);
    setChk('teamux-toggle-vignette', studioState.vignetteEnabled);
    setChk('teamux-toggle-mirror', studioState.mirrorCamera);
    setChk('teamux-toggle-noisegate', studioState.noiseGateEnabled);
    setChk('teamux-toggle-ptt', studioState.pushToTalkEnabled);
    setChk('teamux-toggle-grayscale', studioState.grayscaleEnabled);
    setRng('teamux-range-contrast', 'teamux-contrast-val', studioState.contrast, '%');
    setRng('teamux-range-sat', 'teamux-sat-val', studioState.saturation, '%');
    setRng('teamux-range-shadows', 'teamux-shadows-val', studioState.shadows, '+/-');
    setRng('teamux-range-ambience', 'teamux-ambience-val', studioState.ambience, '%');
    setChk('teamux-toggle-guardian', networkState.guardianEnabled);
    setChk('teamux-toggle-metered', networkState.meteredMode);
    const selBw = document.getElementById('teamux-select-bandwidth');
    if (selBw) selBw.value = networkState.bandwidthMode;

    document.querySelectorAll('.teamux-theme-card').forEach((tc) => {
      const active = tc.dataset.themeKey === currentTheme;
      tc.classList.toggle('active', active);
    });
  };

  const applyStudioStateFromStore = (studioCfg) => {
    if (!studioCfg || typeof studioCfg !== 'object') return;
    if (typeof studioCfg.beautyEnabled === 'boolean') studioState.beautyEnabled = studioCfg.beautyEnabled;
    if (typeof studioCfg.beautyLevel === 'number') studioState.beautyLevel = studioCfg.beautyLevel;
    if (typeof studioCfg.studioLightEnabled === 'boolean') studioState.studioLightEnabled = studioCfg.studioLightEnabled;
    if (typeof studioCfg.vignetteEnabled === 'boolean') studioState.vignetteEnabled = studioCfg.vignetteEnabled;
    if (typeof studioCfg.mirrorCamera === 'boolean') studioState.mirrorCamera = studioCfg.mirrorCamera;
    if (typeof studioCfg.grayscaleEnabled === 'boolean') studioState.grayscaleEnabled = studioCfg.grayscaleEnabled;
    if (typeof studioCfg.contrast === 'number') studioState.contrast = studioCfg.contrast;
    if (typeof studioCfg.saturation === 'number') studioState.saturation = studioCfg.saturation;
    if (typeof studioCfg.shadows === 'number') studioState.shadows = studioCfg.shadows;
    if (typeof studioCfg.ambience === 'number') studioState.ambience = studioCfg.ambience;
    if (typeof studioCfg.noiseGateEnabled === 'boolean') studioState.noiseGateEnabled = studioCfg.noiseGateEnabled;
    if (typeof studioCfg.pushToTalkEnabled === 'boolean') studioState.pushToTalkEnabled = studioCfg.pushToTalkEnabled;
    if (typeof studioCfg.activeTab === 'string') studioState.activeTab = studioCfg.activeTab;
    if (typeof studioCfg.guardianEnabled === 'boolean') networkState.guardianEnabled = studioCfg.guardianEnabled;
    if (typeof studioCfg.bandwidthMode === 'string') networkState.bandwidthMode = studioCfg.bandwidthMode;
    if (typeof studioCfg.meteredMode === 'boolean') networkState.meteredMode = studioCfg.meteredMode;
    if (studioCfg.theme && THEMES[studioCfg.theme]) {
      currentTheme = studioCfg.theme;
      if (isTopFrame && typeof document !== 'undefined') applyTheme(currentTheme, true);
    }
    syncStudioUIFromState();
  };

  const migrateLegacyLocalStorageOnce = () => {
    if (!isTopFrame) return;
    try {
      const legacyMap = {
        theme: safeLsGet('teamux_theme'),
        beautyEnabled: safeLsGet('teamux_beauty_enabled') !== null ? safeLsGet('teamux_beauty_enabled') !== 'false' : undefined,
        beautyLevel: safeLsGet('teamux_beauty_level') !== null ? parseInt(safeLsGet('teamux_beauty_level'), 10) : undefined,
        studioLightEnabled: safeLsGet('teamux_light_enabled') !== null ? safeLsGet('teamux_light_enabled') !== 'false' : undefined,
        vignetteEnabled: safeLsGet('teamux_vignette_enabled') !== null ? safeLsGet('teamux_vignette_enabled') === 'true' : undefined,
        mirrorCamera: safeLsGet('teamux_mirror_camera') !== null ? safeLsGet('teamux_mirror_camera') === 'true' : undefined,
        grayscaleEnabled: safeLsGet('teamux_grayscale_enabled') !== null ? safeLsGet('teamux_grayscale_enabled') === 'true' : undefined,
        contrast: safeLsGet('teamux_contrast') !== null ? parseInt(safeLsGet('teamux_contrast'), 10) : undefined,
        saturation: safeLsGet('teamux_saturation') !== null ? parseInt(safeLsGet('teamux_saturation'), 10) : undefined,
        shadows: safeLsGet('teamux_shadows') !== null ? parseInt(safeLsGet('teamux_shadows'), 10) : undefined,
        ambience: safeLsGet('teamux_ambience') !== null ? parseInt(safeLsGet('teamux_ambience'), 10) : undefined,
        noiseGateEnabled: safeLsGet('teamux_noise_gate') !== null ? safeLsGet('teamux_noise_gate') === 'true' : undefined,
        pushToTalkEnabled: safeLsGet('teamux_ptt') !== null ? safeLsGet('teamux_ptt') === 'true' : undefined,
        activeTab: safeLsGet('teamux_active_tab'),
        guardianEnabled: safeLsGet('teamux_guardian_enabled') !== null ? safeLsGet('teamux_guardian_enabled') !== 'false' : undefined,
        bandwidthMode: safeLsGet('teamux_bandwidth_mode'),
        meteredMode: safeLsGet('teamux_metered_mode') !== null ? safeLsGet('teamux_metered_mode') === 'true' : undefined
      };
      const cleanMigrated = { migratedFromLocalStorage: true };
      Object.keys(legacyMap).forEach((k) => {
        if (legacyMap[k] !== undefined && legacyMap[k] !== null && !Number.isNaN(legacyMap[k])) {
          cleanMigrated[k] = legacyMap[k];
        }
      });
      [
        'teamux_theme', 'teamux_beauty_enabled', 'teamux_beauty_level', 'teamux_light_enabled',
        'teamux_vignette_enabled', 'teamux_mirror_camera', 'teamux_grayscale_enabled',
        'teamux_contrast', 'teamux_saturation', 'teamux_shadows', 'teamux_ambience',
        'teamux_noise_gate', 'teamux_ptt', 'teamux_active_tab', 'teamux_guardian_enabled',
        'teamux_bandwidth_mode', 'teamux_metered_mode'
      ].forEach((k) => { try { localStorage.removeItem(k); } catch (_) {} });

      applyStudioStateFromStore(cleanMigrated);
      window.teamuxBridge?.saveStudioSettings(cleanMigrated);
    } catch (_) {}
  };

  // Sync runtime config from main process
  const applyRuntimeConfig = (cfg) => {
    if (!cfg || typeof cfg !== 'object') return;
    Object.assign(runtimeConfig, cfg);
    if (cfg.studio) {
      applyStudioStateFromStore(cfg.studio);
      if (isTopFrame && !cfg.studio.migratedFromLocalStorage) {
        migrateLegacyLocalStorageOnce();
      }
    }
    if (typeof cfg.adaptiveNetworkGuardian === 'boolean') {
      networkState.guardianEnabled = cfg.adaptiveNetworkGuardian;
    }
    if (cfg.bandwidthMode) {
      networkState.bandwidthMode = cfg.bandwidthMode;
      evaluateAndApplyAdaptiveNetwork(networkState.currentRtt, networkState.currentLoss, networkState.currentBitrate);
    }
  };

  window.addEventListener('teamux-runtime-config', (ev) => applyRuntimeConfig(ev.detail));
  window.teamuxBridge?.onConfigUpdated(applyRuntimeConfig);
  window.teamuxBridge?.onStudioConfigUpdated(applyStudioStateFromStore);
  window.teamuxBridge?.onShowStudio(showStudioWidget);
  window.teamuxBridge?.onPrivacyLockState(applyPrivacyLockState);
  window.teamuxBridge?.onCallStateSync((active) => {
    syncedRemoteCallActive = Boolean(active);
    updateActiveCallBanner();
  });

  function showPopoutToast(labelText) {
    if (!isTopFrame || !document.body) return;
    let toast = document.getElementById('teamux-popout-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'teamux-popout-toast';
      toast.style.cssText = [
        'position:fixed',
        'top:58px',
        'left:50%',
        'transform:translateX(-50%)',
        'z-index:2147483647',
        'background:rgba(15,23,42,0.95)',
        'color:#f8fafc',
        'border:1px solid #38bdf8',
        'border-radius:24px',
        'padding:7px 16px',
        'font-size:12.5px',
        'font-weight:600',
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
        'box-shadow:0 8px 24px rgba(0,0,0,0.55)',
        'pointer-events:none',
        'transition:opacity 0.25s ease'
      ].join(';');
      document.body.appendChild(toast);
    }
    const clean = labelText && labelText.length > 0 ? labelText : 'View';
    toast.textContent = `🪟 Opened ${clean} in separate window — your meeting stays active here`;
    toast.style.opacity = '1';
    toast.style.display = 'block';
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => { toast.style.display = 'none'; }, 250);
    }, 3000);
  }

  function findMatchingPopoutNavItem(target) {
    if (!target) return null;
    const roots = collectAllRoots(document);
    const wantTid = (target.dataTid || '').trim();
    const wantLabel = (target.label || target.ariaLabel || '').trim().toLowerCase();

    if (wantTid) {
      for (const root of roots) {
        try {
          const el = root.querySelector(`[data-tid="${CSS.escape(wantTid)}"]`);
          if (el && el.getClientRects && el.getClientRects().length > 0) return el;
        } catch (_) {}
      }
    }

    if (!wantLabel) return null;
    const candidateSelector = '[data-tid*="app-bar" i] button, [data-tid*="app-bar" i] a, [data-tid*="app-bar" i] [role="tab"], [data-tid*="app-bar" i] [role^="menuitem"], [data-tid^="app-bar-"], nav[aria-label*="App bar" i] button, nav[aria-label*="App bar" i] [role="tab"], button, [role="tab"], [role^="menuitem"], a';
    for (const root of roots) {
      let candidates = [];
      try {
        candidates = root.querySelectorAll(candidateSelector);
      } catch (_) {}
      for (const el of candidates) {
        if (!el.getClientRects || el.getClientRects().length === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.left > 140) continue;
        const aria = (el.getAttribute('aria-label') || '').split(',')[0].trim().toLowerCase();
        const title = (el.getAttribute('title') || '').split(',')[0].trim().toLowerCase();
        const text = (el.textContent || '').trim().split(/\r?\n/)[0].trim().toLowerCase();
        if (aria === wantLabel || title === wantLabel || text === wantLabel) {
          return el;
        }
      }
    }
    return null;
  }

  function isTeamsWorkspaceReady() {
    const roots = collectAllRoots(document);
    for (const root of roots) {
      try {
        const mainEl = root.querySelector('[role="main"], [data-tid="chat-list"], [data-tid="message-pane"], [data-tid="team-list"], [data-tid="activity-feed"], [data-tid="calendar-container"]');
        if (mainEl) {
          const textLen = (mainEl.innerText || '').trim().length;
          const childControls = mainEl.querySelectorAll('iframe, canvas, button, [role="listitem"], [role="row"], [role="grid"], [role="treeitem"], article').length;
          if (textLen > 30 || childControls > 4) return true;
        }
      } catch (_) {}
    }
    return false;
  }

  function hasNonEmptyPopoutContent() {
    const roots = collectAllRoots(document);
    for (const root of roots) {
      try {
        const mainEl = root.querySelector('[role="main"]');
        if (!mainEl) continue;
        const textLen = (mainEl.innerText || '').trim().length;
        const nodes = mainEl.querySelectorAll('iframe, [role="grid"], [role="listitem"], [role="row"], button').length;
        if (textLen > 15 || nodes > 1) return true;
      } catch (_) {}
    }
    return false;
  }

  function clickPopoutNavElement(el) {
    if (!el) return;
    try {
      el.focus();
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      el.click();
    } catch (_) {
      try { el.click(); } catch (_) {}
    }
  }

  let popoutRetryTimer = null;

  function navigatePopoutToTarget(target) {
    if (!isTopFrame || !target) return;
    if (popoutNavTimer) {
      clearInterval(popoutNavTimer);
      popoutNavTimer = null;
    }
    if (popoutRetryTimer) {
      clearTimeout(popoutRetryTimer);
      popoutRetryTimer = null;
    }

    let firstButtonSeenAt = 0;

    const tryClickTarget = (forceNow = false) => {
      const match = findMatchingPopoutNavItem(target);
      if (!match) return false;
      if (!firstButtonSeenAt) firstButtonSeenAt = Date.now();

      // Wait until Teams initial workspace finishes booting (up to 4.5s max after app-bar appears)
      // so clicking Calendar/Chat never races React's startup router into a black empty pane.
      const waitedMs = Date.now() - firstButtonSeenAt;
      if (!forceNow && (!isTeamsWorkspaceReady() || waitedMs < 700) && waitedMs < 5000) {
        return false;
      }

      clickPopoutNavElement(match);
      window.teamuxBridge?.markPopoutTargetApplied();

      // Safety recovery: if target pane stays empty after switching, re-trigger once cleanly
      popoutRetryTimer = setTimeout(() => {
        popoutRetryTimer = null;
        if (!hasNonEmptyPopoutContent()) {
          const retryEl = findMatchingPopoutNavItem(target);
          if (retryEl) clickPopoutNavElement(retryEl);
        }
      }, 3200);
      return true;
    };

    if (tryClickTarget()) return;

    let attempts = 0;
    popoutNavTimer = setInterval(() => {
      attempts++;
      const timedOut = attempts >= 55;
      if (tryClickTarget(timedOut) || timedOut) {
        clearInterval(popoutNavTimer);
        popoutNavTimer = null;
      }
    }, 350);
  }

  if (isTopFrame) {
    window.addEventListener('pointerdown', (ev) => {
      if (isBrowsePopoutWindow && ev.isTrusted && popoutRetryTimer) {
        clearTimeout(popoutRetryTimer);
        popoutRetryTimer = null;
      }
    }, true);

    window.teamuxBridge?.getWindowRole().then((role) => {
      if (role && role.isBrowsePopout) {
        isBrowsePopoutWindow = true;
        const studioEl = document.getElementById('teamux-studio-widget');
        if (studioEl && !studioState.activeVideoStream) {
          studioEl.style.display = 'none';
        }
        updateActiveCallBanner();
        if (role.target) navigatePopoutToTarget(role.target);
      }
    }).catch(() => {});

    window.teamuxBridge?.onPopoutNavigateTarget((target) => {
      if (target) navigatePopoutToTarget(target);
    });
  }

  let lastCount = 0;
  function checkTitleForBadges(title) {
    if (!isTopFrame || !title) return;
    const match = title.match(/\((\d+)\)/);
    const count = match ? parseInt(match[1], 10) : 0;
    if (count !== lastCount) {
      lastCount = count;
      window.teamuxBridge?.sendUnreadCount(count);
    }
  }

  // Intercept left App Bar clicks in window capture phase during an active call
  // so React/Fluent UI cannot navigate the meeting window away to Calendar/Teams/Chat.
  if (isTopFrame) {
    const EXCLUDED_TEAMUX_SEL = '#teamux-studio-widget, #teamux-call-banner, #teamux-popout-toast, #teamux-canary-notice';
    const EXCLUDED_CALL_CTRL_SEL = '[data-tid*="hangup" i], #hangup-button, [data-tid*="calling-toolbar" i], [data-tid*="calling-controls" i], [data-tid*="control-bar" i], [data-tid*="call-controls" i], [data-tid*="microphone" i], [data-tid*="camera" i], [data-tid*="share" i], [data-tid*="roster" i], [data-tid*="participant" i], [data-tid*="reaction" i], [data-tid*="raise" i], [data-tid*="meeting-chat" i], [aria-label*="Leave call" i], [aria-label*="Hang up" i]';
    const APP_BAR_CONTAINER_SEL = '[data-tid="app-bar"], [data-tid="app-bar-items"], [data-tid="app-bar-wrapper"], [data-tid*="app-bar" i], nav[aria-label*="App bar" i], nav[aria-label*="Primary" i], [class*="app-bar" i], [id*="app-bar" i]';
    const CLICKABLE_NAV_SEL = 'button, a, [role="button"], [role="tab"], [role^="menuitem"], [role="treeitem"], [role="option"], [role="link"], [data-tid^="app-bar-"], [tabindex]';
    const TEAMS_KEY_SHORTCUTS = { '1': 'Activity', '2': 'Chat', '3': 'Teams', '4': 'Calendar', '5': 'Calls', '6': 'OneDrive' };

    const getEventPath = (e) => {
      if (e && typeof e.composedPath === 'function') {
        const p = e.composedPath();
        if (p && p.length > 0) return p;
      }
      const out = [];
      let cur = e ? e.target : null;
      while (cur) {
        out.push(cur);
        cur = cur.parentNode || cur.host || null;
      }
      return out;
    };

    const findSidebarNavTarget = (e) => {
      if (isBrowsePopoutWindow || !isCallInProgress()) return null;
      const path = getEventPath(e);
      if (path.length === 0) return null;

      let navContainer = null;
      let clickableEl = null;

      for (const node of path) {
        if (!node || node.nodeType !== 1 || typeof node.matches !== 'function') continue;
        if (node.matches(EXCLUDED_TEAMUX_SEL) || node.matches(EXCLUDED_CALL_CTRL_SEL)) {
          return null;
        }
        if (!clickableEl && node.matches(CLICKABLE_NAV_SEL)) {
          clickableEl = node;
        }
        if (!navContainer) {
          if (node.matches(APP_BAR_CONTAINER_SEL)) {
            navContainer = node;
          } else if (node.matches('nav, [role="navigation"], [role="tablist"], [role="menubar"], aside')) {
            try {
              const r = node.getBoundingClientRect();
              if (r.left <= 36 && r.width >= 30 && r.width <= 135 && r.height >= 150) {
                navContainer = node;
              }
            } catch (_) {}
          }
        }
      }

      if (!clickableEl) return null;

      let inLeftRail = Boolean(navContainer);
      if (!inLeftRail) {
        try {
          const rect = clickableEl.getBoundingClientRect();
          if (rect.left <= 96 && rect.right <= 130 && rect.top >= 32 && rect.height >= 20 && rect.height <= 96) {
            inLeftRail = true;
          }
        } catch (_) {}
      }
      if (!inLeftRail) return null;

      const aria = (clickableEl.getAttribute('aria-label') || '').trim();
      const titleAttr = (clickableEl.getAttribute('title') || '').trim();
      const tid = (clickableEl.getAttribute('data-tid') || '').trim();
      const text = (clickableEl.textContent || '').trim().split(/\r?\n/)[0].trim();
      const cleanLabel = (aria || titleAttr || text).split(',')[0].trim().slice(0, 60);

      return {
        label: cleanLabel,
        dataTid: tid,
        ariaLabel: aria
      };
    };

    let lastPopoutTriggerTime = 0;
    let lastPopoutTriggerKey = '';
    let pendingPopoutFallbackTimer = null;

    const triggerPopoutForTarget = (targetInfo) => {
      const now = Date.now();
      const targetKey = `${targetInfo?.label || ''}|${targetInfo?.dataTid || ''}`;
      if (targetKey === lastPopoutTriggerKey && now - lastPopoutTriggerTime < 280) return;
      if (now - lastPopoutTriggerTime < 120) return;
      lastPopoutTriggerTime = now;
      lastPopoutTriggerKey = targetKey;
      if (pendingPopoutFallbackTimer) {
        clearTimeout(pendingPopoutFallbackTimer);
        pendingPopoutFallbackTimer = null;
      }
      window.teamuxBridge?.openPopoutView(targetInfo);
      showPopoutToast(targetInfo && targetInfo.label ? targetInfo.label : 'View');
    };

    const handleWindowNavIntercept = (e) => {
      const targetInfo = findSidebarNavTarget(e);
      if (!targetInfo) return;

      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }

      if (e.type === 'click' || e.type === 'auxclick') {
        triggerPopoutForTarget(targetInfo);
      } else if (e.type === 'pointerup' || e.type === 'mouseup') {
        if (!pendingPopoutFallbackTimer) {
          pendingPopoutFallbackTimer = setTimeout(() => {
            pendingPopoutFallbackTimer = null;
            triggerPopoutForTarget(targetInfo);
          }, 70);
        }
      }
    };

    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick'].forEach((evtName) => {
      window.addEventListener(evtName, handleWindowNavIntercept, true);
    });

    window.addEventListener('keydown', (e) => {
      if (isBrowsePopoutWindow || !isCallInProgress()) return;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && TEAMS_KEY_SHORTCUTS[e.key]) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        const label = TEAMS_KEY_SHORTCUTS[e.key];
        triggerPopoutForTarget({ label, dataTid: '', ariaLabel: label });
        return;
      }

      if ((e.key === 'Enter' || e.key === ' ') && document.activeElement) {
        let deepActive = document.activeElement;
        while (deepActive && deepActive.shadowRoot && deepActive.shadowRoot.activeElement) {
          deepActive = deepActive.shadowRoot.activeElement;
        }
        const targetInfo = findSidebarNavTarget({ target: deepActive });
        if (targetInfo) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          triggerPopoutForTarget(targetInfo);
        }
      }
    }, true);
  }

  // -------------------------------------------------------------
  // Selector canary: early warning when a Teams update renames a DOM hook Teamux relies on.
  // Logs one "[Teamux Canary] <id>: selector not found" line per feature per session (page console + main log)
  // and shows one small dismissible notice. Nothing is sent outside this machine.
  // -------------------------------------------------------------
  const CANARY_FEATURE_LABELS = {
    'call-controls': 'Return-to-call banner and hang-up clean-up',
    'app-bar': 'Opening Calendar or Chat in a separate window during a call',
    'theme-layout': 'Teamux themes'
  };
  const CANARY_CALL_SEL = [
    ACTIVE_CALL_DOM_SELECTOR,
    '[data-tid="return-to-call-button"]',
    '[data-tid="calling-header-return-button"]',
    '[data-tid*="calling-pip" i]',
    '[data-tid*="calling-mini" i]',
    '[aria-label*="Return to call" i]',
    '[aria-label*="Return to meeting" i]'
  ].join(', ');
  const CANARY_APP_BAR_SEL = '[data-tid="app-bar"], [data-tid="app-bar-items"], [data-tid="app-bar-wrapper"], [data-tid*="app-bar" i], nav[aria-label*="App bar" i]';
  const CANARY_THEME_LAYOUT_SEL = '[data-tid="app-layout"], [data-tid="app-header"], [data-tid="chat-list"], [data-tid="chat-pane"], [data-tid="message-pane"], [data-tid="team-list"]';
  // The signed-in Teams shell tags many elements with data-tid; sign-in and marketing pages do not.
  const CANARY_SHELL_MIN_TIDS = 25;
  const pendingCanaryNotices = [];

  const canaryDocs = () => {
    const docs = [document];
    try {
      for (const fr of document.querySelectorAll('iframe')) {
        try { if (fr.contentDocument) docs.push(fr.contentDocument); } catch (_) {}
      }
    } catch (_) {}
    return docs;
  };
  const canaryExists = (selector) => canaryDocs().some((doc) => {
    try { return Boolean(doc.querySelector(selector)); } catch (_) { return false; }
  });
  const isTeamsShellLoaded = () => {
    try {
      return document.visibilityState !== 'hidden' &&
        document.querySelectorAll('[data-tid]').length >= CANARY_SHELL_MIN_TIDS;
    } catch (_) {
      return false;
    }
  };

  function renderCanaryNotice() {
    if (!isTopFrame || !document.body || runtimeConfig.isPrivacyLocked || pendingCanaryNotices.length === 0) return;
    let box = document.getElementById('teamux-canary-notice');
    if (!box) {
      box = document.createElement('div');
      box.id = 'teamux-canary-notice';
      box.setAttribute('role', 'status');
      box.style.cssText = [
        'position:fixed',
        'bottom:18px',
        'left:18px',
        'max-width:360px',
        'z-index:2147483646',
        'background:rgba(15,23,42,0.96)',
        'color:#f8fafc',
        'border:1px solid #f59e0b',
        'border-radius:10px',
        'padding:10px 12px',
        'font-size:12.5px',
        'line-height:1.4',
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
        'box-shadow:0 8px 24px rgba(0,0,0,0.55)'
      ].join(';');
      const title = document.createElement('div');
      title.style.cssText = 'font-weight:700;margin-bottom:4px;';
      title.textContent = 'Teams has changed. Some Teamux features may need an update.';
      const list = document.createElement('ul');
      list.id = 'teamux-canary-list';
      list.style.cssText = 'margin:0 0 8px 16px;padding:0;';
      const btn = document.createElement('button');
      btn.id = 'teamux-canary-dismiss';
      btn.type = 'button';
      btn.textContent = 'Dismiss';
      btn.style.cssText = 'background:#334155;color:#f8fafc;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px;';
      btn.addEventListener('click', () => box.remove());
      box.appendChild(title);
      box.appendChild(list);
      box.appendChild(btn);
      document.body.appendChild(box);
    }
    const list = box.querySelector('#teamux-canary-list');
    while (pendingCanaryNotices.length > 0) {
      const id = pendingCanaryNotices.shift();
      const li = document.createElement('li');
      li.setAttribute('data-canary-id', id);
      li.textContent = CANARY_FEATURE_LABELS[id] || id;
      if (list) list.appendChild(li);
    }
  }

  function startSelectorCanary() {
    if (!isTopFrame || typeof createSelectorCanary !== 'function' || window.__teamuxCanaryStarted) return;
    window.__teamuxCanaryStarted = true;
    // Grace and interval can only be shortened by the main process config (used by the smoke test).
    const clampMs = (v, fallback) => (Number.isFinite(v) && v >= 250 ? Math.min(v, 600000) : fallback);
    const canary = createSelectorCanary({
      graceMs: () => (Number.isFinite(runtimeConfig.canaryGraceMs) ? clampMs(runtimeConfig.canaryGraceMs, undefined) : undefined),
      log: (line) => console.warn(line),
      onReport: (check) => {
        window.teamuxBridge?.reportSelectorCanary(check.id);
        pendingCanaryNotices.push(check.id);
        renderCanaryNotice();
      },
      checks: [
        {
          id: 'call-controls',
          graceMs: 60000,
          // A live WebRTC connection in the main window means a call is running, so call controls must exist.
          isExpected: () => !isBrowsePopoutWindow && hasLivePeerConnection(),
          isFound: () => canaryExists(CANARY_CALL_SEL)
        },
        {
          id: 'app-bar',
          graceMs: 60000,
          isExpected: () => !isBrowsePopoutWindow && isTeamsShellLoaded(),
          isFound: () => canaryExists(CANARY_APP_BAR_SEL)
        },
        {
          id: 'theme-layout',
          graceMs: 60000,
          isExpected: () => currentTheme !== 'default' && isTeamsShellLoaded(),
          isFound: () => canaryExists(CANARY_THEME_LAYOUT_SEL)
        }
      ]
    });
    const loop = () => {
      canary.tick();
      renderCanaryNotice();
      if (canary.reported().length >= Object.keys(CANARY_FEATURE_LABELS).length) return;
      setTimeout(loop, clampMs(runtimeConfig.canaryIntervalMs, 15000));
    };
    setTimeout(loop, 2000);
  }

  const initTopFrameOnDomReady = () => {
    if (!isTopFrame) return;

    const style = document.createElement('style');
    style.id = 'teamux-custom-styles';
    style.textContent = '[data-tid="download-desktop-app-banner"],[data-tid="app-download-banner"],.download-desktop-banner,.use-desktop-app-bar{display:none!important;}';
    (document.head || document.documentElement).appendChild(style);

    applyTheme(currentTheme, true);
    injectStudioUI();
    if (isBrowsePopoutWindow && !studioState.activeVideoStream) {
      const studioEl = document.getElementById('teamux-studio-widget');
      if (studioEl) studioEl.style.display = 'none';
    }
    updateActiveCallBanner();
    syncSelfViewMirrorState();
    startSelectorCanary();

    // Watchdog for SPA navigation & cross-frame call state sync (lightweight)
    setInterval(() => {
      if (document.body && !document.getElementById('teamux-studio-widget')) injectStudioUI();
      if (isBrowsePopoutWindow && !studioState.activeVideoStream) {
        const studioEl = document.getElementById('teamux-studio-widget');
        if (studioEl) studioEl.style.display = 'none';
      }
      if (!document.getElementById('teamux-theme-styles') && currentTheme !== 'default') applyTheme(currentTheme, true);
      updateActiveCallBanner();
      syncSelfViewMirrorState();
      if (runtimeConfig.loudRingAlert && document.querySelector('[data-tid="accept-call-button"], [aria-label*="Accept with audio"]')) {
        playLoudRingChime();
      }
    }, 2000);

    // P6: MutationObserver only (removed redundant 5s polling interval)
    const titleElement = document.querySelector('title');
    if (titleElement) {
      new MutationObserver(() => checkTitleForBadges(document.title)).observe(titleElement, { childList: true });
      checkTitleForBadges(document.title);
    }

    // Keyboard shortcuts: Ctrl+Shift+V (Away Slate), Ctrl+Space (Push-to-Talk)
    window.addEventListener('keydown', (e) => {
      if (runtimeConfig.isPrivacyLocked) return;
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyV') {
        studioState.awaySlateActive = !studioState.awaySlateActive;
        const chk = document.getElementById('teamux-toggle-away');
        if (chk) chk.checked = studioState.awaySlateActive;
        syncSelfViewMirrorState();
        syncLowHwSlateSwap();
        if (!studioState.awaySlateActive && currentCameraContext) currentCameraContext.resumeRender();
      }
      if (studioState.pushToTalkEnabled && e.ctrlKey && e.code === 'Space' && !studioState.pttActive) {
        studioState.pttActive = true;
        if (currentAudioContextCtrl) currentAudioContextCtrl.updateGain();
      }
    });

    window.addEventListener('keyup', (e) => {
      if (studioState.pushToTalkEnabled && (e.code === 'Space' || !e.ctrlKey) && studioState.pttActive) {
        studioState.pttActive = false;
        if (currentAudioContextCtrl) currentAudioContextCtrl.updateGain();
      }
    });

    document.addEventListener('click', (e) => {
      const el = e.target;
      if (!el || !el.closest) return;
      if (el.closest('[data-tid*="hangup"], [data-tid*="call-end"], [aria-label*="Leave"], [aria-label*="Hang up"], #hangup-button')) {
        setTimeout(() => {
          stopAllStreams();
          setTimeout(updateActiveCallBanner, 1000);
        }, 150);
      }
    }, true);
  };

  if (typeof document !== 'undefined' && document.readyState !== 'loading') {
    initTopFrameOnDomReady();
  } else {
    window.addEventListener('DOMContentLoaded', initTopFrameOnDomReady);
  }

  // Not "beforeunload": that also fires when the user then decides to stay, and it used to switch the
  // camera and microphone off in the middle of the meeting.
  window.addEventListener('pagehide', stopAllStreams);
}

// Execute page-world hook only on authorized Teams origins
if (IS_TEAMS_ALLOWED_HOST) {
  try {
    webFrame.executeJavaScript(`(${initTeamuxPageHook.toString()})(${createTeamuxSelectorCanary.toString()}, ${createTeamuxNetworkGuardian.toString()});`);
  } catch (err) {
    console.error('[Teamux Preload] Failed to inject page hook:', err);
  }

  // Fetch runtime config from main process and sync it into the page world
  ipcRenderer.invoke('get-runtime-config').then((cfg) => {
    if (!cfg) return;
    try {
      webFrame.executeJavaScript(`window.dispatchEvent(new CustomEvent('teamux-runtime-config', { detail: ${JSON.stringify(cfg)} }));`);
    } catch (_) {}
  }).catch(() => {});
}

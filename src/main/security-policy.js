// src/main/security-policy.js
// Pure-Node origin, permission, and subframe navigation policy shared across main process and tests.

// Hosts allowed as a TOP-LEVEL page inside Teamux (main window, pop-up windows, IPC senders,
// launch URLs). Teamux has no address bar, so only Teams itself and Microsoft sign-in may load here:
// a page on any other host opens in the system browser instead, where the user can see its address.
// Every entry is a Microsoft-run service that does not host customer-authored pages.
const TRUSTED_DOMAINS = Object.freeze([
  'teams.cloud.microsoft',        // Teams (work/school), new domain
  'teams.microsoft.com',          // Teams (work/school), classic domain and meeting join links
  'teams.live.com',               // Teams (personal)
  'microsoftonline.com',          // Entra ID sign-in: login., device.login., passwordreset.
  'login.microsoft.com',          // Entra ID sign-in (alternate endpoint)
  'login.live.com',               // Microsoft account sign-in
  'account.live.com',             // Microsoft account security prompts during sign-in
  'mysignins.microsoft.com',      // MFA / security-info registration interrupt during sign-in
  'microsoftazuread-sso.com',     // Entra Seamless SSO (autologon)
  'msftidentity.com',             // Microsoft identity endpoint (added in v2.2.2 for sign-in)
  'msftauth.net',                 // Microsoft sign-in page assets (aadcdn.msftauth.net)
  'cdn.office.net'                // Teams/Office static asset CDN (statics.teams.cdn.office.net, res.cdn.office.net)
]);

// Additional hosts Teams embeds INSIDE its own UI as subframes (file previews, Office web apps,
// SharePoint and Loop tabs, calendar, calling). They show inside the Teams window, so they are
// allowed as iframes only, never as a whole page or pop-up.
const EMBED_ONLY_DOMAINS = Object.freeze([
  'cloud.microsoft',
  'microsoft.com',
  'live.com',
  'office.com',
  'office365.com',
  'office.net',
  'sharepoint.com',
  'skype.com',
  'msecnd.net',
  'public.onecdn.static.microsoft' // Teams static files (its third-party cookie check page), seen January 2027
]);

const EMBED_TRUSTED_DOMAINS = Object.freeze([...TRUSTED_DOMAINS, ...EMBED_ONLY_DOMAINS]);

const MEDIA_TRUSTED_DOMAINS = Object.freeze([
  'teams.cloud.microsoft',
  'teams.microsoft.com',
  'teams.live.com'
]);

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TRUSTED_HOST_REGEX = new RegExp(`(^|\\.)(${TRUSTED_DOMAINS.map(escapeRegex).join('|')})$`, 'i');
const MEDIA_TRUSTED_HOST_REGEX = new RegExp(`(^|\\.)(${MEDIA_TRUSTED_DOMAINS.map(escapeRegex).join('|')})$`, 'i');
const EMBED_TRUSTED_HOST_REGEX = new RegExp(`(^|\\.)(${EMBED_TRUSTED_DOMAINS.map(escapeRegex).join('|')})$`, 'i');

const ALLOWED_MEDIA_PERMISSIONS = new Set([
  'media',
  'mediaKeySystem',
  'notifications',
  'display-capture',
  'fullscreen',
  'clipboard-sanitized-write',
  'clipboard-read',
  'speaker-selection',
  'pointerLock',
  'idle-detection',
  'screen-wake-lock' // keeps the display on during meetings
]);

const BASIC_SAFE_PERMISSIONS = new Set([
  'fullscreen',
  'clipboard-sanitized-write'
]);

function isTrustedOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return TRUSTED_HOST_REGEX.test(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function isEmbeddableOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return EMBED_TRUSTED_HOST_REGEX.test(parsed.hostname);
  } catch (_) {
    return false;
  }
}

// The three Teams web apps themselves (also the only hosts that get camera, mic and screen sharing).
function isTeamsAppOrigin(rawUrl) {
  return isMediaPermissionOrigin(rawUrl);
}

function isMediaPermissionOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return MEDIA_TRUSTED_HOST_REGEX.test(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function checkPermissionAllowed(permission, originUrl) {
  if (ALLOWED_MEDIA_PERMISSIONS.has(permission) && isMediaPermissionOrigin(originUrl)) {
    return true;
  }
  if (BASIC_SAFE_PERMISSIONS.has(permission) && isEmbeddableOrigin(originUrl)) {
    return true;
  }
  return false;
}

function isFrameUrlAllowedForSubframe(url) {
  if (!url || typeof url !== 'string') return false;
  return url === 'about:blank' || url.startsWith('blob:') || url.startsWith('data:') || isEmbeddableOrigin(url);
}

module.exports = {
  TRUSTED_DOMAINS,
  EMBED_ONLY_DOMAINS,
  EMBED_TRUSTED_DOMAINS,
  MEDIA_TRUSTED_DOMAINS,
  TRUSTED_HOST_REGEX,
  EMBED_TRUSTED_HOST_REGEX,
  MEDIA_TRUSTED_HOST_REGEX,
  ALLOWED_MEDIA_PERMISSIONS,
  BASIC_SAFE_PERMISSIONS,
  isTrustedOrigin,
  isEmbeddableOrigin,
  isTeamsAppOrigin,
  isMediaPermissionOrigin,
  checkPermissionAllowed,
  isFrameUrlAllowedForSubframe
};

// src/main/security-policy.js
// Pure-Node origin, permission, and subframe navigation policy shared across main process and tests.

const TRUSTED_DOMAINS = Object.freeze([
  'teams.cloud.microsoft',
  'teams.microsoft.com',
  'cloud.microsoft',
  'teams.live.com',
  'microsoft.com',
  'microsoftonline.com',
  'live.com',
  'office.com',
  'office365.com',
  'office.net',
  'sharepoint.com',
  'skype.com',
  'msftauth.net',
  'msecnd.net',
  'microsoftazuread-sso.com',
  'msftidentity.com'
]);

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
  'idle-detection'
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
  if (BASIC_SAFE_PERMISSIONS.has(permission) && isTrustedOrigin(originUrl)) {
    return true;
  }
  return false;
}

function isFrameUrlAllowedForSubframe(url) {
  if (!url || typeof url !== 'string') return false;
  return url === 'about:blank' || url.startsWith('blob:') || url.startsWith('data:') || isTrustedOrigin(url);
}

module.exports = {
  TRUSTED_DOMAINS,
  MEDIA_TRUSTED_DOMAINS,
  TRUSTED_HOST_REGEX,
  MEDIA_TRUSTED_HOST_REGEX,
  ALLOWED_MEDIA_PERMISSIONS,
  BASIC_SAFE_PERMISSIONS,
  isTrustedOrigin,
  isMediaPermissionOrigin,
  checkPermissionAllowed,
  isFrameUrlAllowedForSubframe
};

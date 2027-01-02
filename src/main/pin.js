// src/main/pin.js
// PIN hashing and the wrong-PIN delay. Pure Node, so it is unit-tested without Electron.

const crypto = require('crypto');

const NEW_PIN_REGEX = /^\d{6,12}$/;     // what a newly chosen PIN must look like
const ANY_PIN_REGEX = /^\d{4,12}$/;     // also accepts 4-digit PINs saved by Teamux 2.2 and earlier
const MAX_LOCKOUT_MS = 15 * 60 * 1000;

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPinHash(pin, storedHash) {
  if (!pin || !ANY_PIN_REGEX.test(String(pin)) || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const expected = Buffer.from(hexDigest, 'hex');
    if (expected.length === 0) return false;
    const actual = crypto.scryptSync(String(pin), salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (_) {
    return false;
  }
}

// Four quick mistakes are forgiven; from the fifth the wait is 30 s, doubling up to 15 minutes.
function lockoutDelayMs(failedAttempts) {
  if (failedAttempts < 5) return 0;
  return Math.min(MAX_LOCKOUT_MS, 30000 * Math.pow(2, Math.min(failedAttempts - 5, 10)));
}

// Time left, limited to the longest possible wait so a changed clock cannot lock someone out for years.
function remainingLockoutMs(lockoutUntil, now) {
  const left = Number(lockoutUntil) - now;
  return Number.isFinite(left) && left > 0 ? Math.min(left, MAX_LOCKOUT_MS) : 0;
}

module.exports = { NEW_PIN_REGEX, ANY_PIN_REGEX, MAX_LOCKOUT_MS, hashPin, verifyPinHash, lockoutDelayMs, remainingLockoutMs };

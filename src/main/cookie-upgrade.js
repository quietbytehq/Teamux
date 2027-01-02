// src/main/cookie-upgrade.js
// Turning on cookie encryption only affects cookies written from then on. A sign-in saved by
// Teamux 2.2 or earlier would stay readable on disk until Microsoft happened to renew it, so the
// first start of an encrypting build writes every saved cookie again.

function cookieUrl(cookie) {
  return `${cookie.secure ? 'https' : 'http'}://${String(cookie.domain || '').replace(/^\./, '')}${cookie.path || '/'}`;
}

function toSetDetails(cookie) {
  const details = {
    url: cookieUrl(cookie),
    name: cookie.name,
    value: cookie.value,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    expirationDate: cookie.expirationDate
  };
  // A host-only cookie (all "__Host-" ones) must be set without a domain.
  if (!cookie.hostOnly) details.domain = cookie.domain;
  return details;
}

// Returns { rewritten, dropped }. A cookie that cannot be written again is removed: signing in once
// more is better than leaving it readable.
async function reencryptCookies(session) {
  const { cookies } = session;
  const saved = (await cookies.get({})).filter((c) => !c.session);
  let rewritten = 0;
  let dropped = 0;
  // Clear everything in one go: removing by name misses partitioned cookies (embedded SharePoint and
  // similar) and hits same-named cookies of a parent domain. Electron cannot write a partitioned
  // cookie, so those come back as ordinary ones, which the same embedded pages still receive.
  await session.clearStorageData({ storages: ['cookies'] });
  for (const cookie of saved) {
    try {
      await cookies.set(toSetDetails(cookie));
      rewritten++;
    } catch (_) {
      dropped++;
    }
  }
  await cookies.flushStore();
  return { rewritten, dropped };
}

module.exports = { reencryptCookies, toSetDetails, cookieUrl };

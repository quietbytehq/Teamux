// test/network-guardian.test.js
// Network Guardian decisions on simulated links (one sample = 2.5 seconds of a call).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../src/preload/teams-preload.js'), 'utf8').replace(/\r\n/g, '\n');
const block = source.match(/\/\/ BEGIN teamux-network-guardian\n([\s\S]*?)\/\/ END teamux-network-guardian/);
assert.ok(block, 'guardian markers not found');
const createGuardian = new Function(`${block[1]}\nreturn createTeamuxNetworkGuardian;`)();

const CAP = { 'audio-only': 30000, '360p': 250000, '480p': 500000, '720p': 2000000 };

// Repeatable pseudo-random numbers, so a failure can be reproduced.
function rng(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
}

// A link with a real capacity. Like the browser's estimator, the estimate grows slowly and cannot go
// far above what is being sent; sending more than the link carries causes delay and loss.
function createLink({ rtt, jitter = 0, baseLoss = 0, capacity, seed = 7 }) {
  const rand = rng(seed);
  const link = { capacity, estimate: 300000 };
  link.measure = (tier) => {
    const limit = Math.min(link.capacity * 0.95, Math.max(CAP[tier] * 1.5, 100000));
    link.estimate = Math.min(limit, Math.max(link.estimate, 50000) * 1.9);
    const sending = Math.min(CAP[tier], link.estimate * 1.05) + 40000;
    const overload = sending > link.capacity;
    return {
      rtt: rtt + rand() * jitter + (overload ? 400 : 0),
      loss: baseLoss * (0.5 + rand()) + (overload ? 12 : 0),
      bwe: link.estimate,
      limited: link.estimate < CAP[tier]
    };
  };
  return link;
}

function run(guardian, link, samples, startTier = '720p', maxTier) {
  const tiers = [];
  let tier = startTier;
  for (let i = 0; i < samples; i++) {
    tier = guardian.sample(link.measure(tier), maxTier).tier;
    tiers.push(tier);
  }
  return tiers;
}

test('healthy satellite link (600 ms, jitter) keeps full video and never goes audio-only', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const tiers = run(createGuardian(), createLink({ rtt: 600, jitter: 80, baseLoss: 1, capacity: 5e6, seed }), 400);
    assert.ok(!tiers.includes('audio-only'), `seed ${seed} went audio-only`);
    assert.equal(tiers.at(-1), '720p');
    assert.ok(tiers.filter((t) => t === '720p').length > 360, `seed ${seed} spent too long below 720p`);
  }
});

test('steady light loss on a radio link does not latch a low tier', () => {
  const guardian = createGuardian();
  const link = createLink({ rtt: 620, jitter: 120, baseLoss: 3, capacity: 3e5 });
  const low = run(guardian, link, 60);
  link.capacity = 5e6;
  const after = run(guardian, link, 200, low.at(-1));
  assert.equal(after.at(-1), '720p');
});

test('recovers from audio-only once the link is healthy again', () => {
  const guardian = createGuardian();
  const link = createLink({ rtt: 600, jitter: 60, capacity: 60000 });
  const bad = run(guardian, link, 40);
  assert.ok(bad.includes('audio-only'), 'a 60 kbps link must fall back to audio');
  link.capacity = 5e6;
  const good = run(guardian, link, 120, bad.at(-1));
  assert.equal(good.at(-1), '720p');
  assert.ok(good.indexOf('360p') >= 0 && good.indexOf('360p') <= 26, 'video should return within about a minute');
});

test('a slow link settles on a tier it can carry instead of audio-only', () => {
  const tiers = run(createGuardian(), createLink({ rtt: 600, jitter: 50, capacity: 420000 }), 400).slice(50);
  const share = (t) => tiers.filter((x) => x === t).length / tiers.length;
  assert.ok(share('audio-only') < 0.02, `audio-only ${share('audio-only')}`);
  assert.ok(share('360p') + share('480p') > 0.9);
});

test('steps down one tier at a time and not for a single bad sample', () => {
  const guardian = createGuardian();
  for (let i = 0; i < 5; i++) guardian.sample({ rtt: 50, loss: 0, bwe: 3e6 });
  assert.equal(guardian.sample({ rtt: 900, loss: 30, bwe: 3e6 }).tier, '720p');
  assert.equal(guardian.sample({ rtt: 50, loss: 0, bwe: 3e6 }).tier, '720p');
  guardian.sample({ rtt: 900, loss: 30, bwe: 3e6 });
  assert.equal(guardian.sample({ rtt: 900, loss: 30, bwe: 3e6 }).tier, '480p');
});

test('a permanent change of route delay is accepted as the new normal', () => {
  const guardian = createGuardian();
  for (let i = 0; i < 30; i++) guardian.sample({ rtt: 60, loss: 0, bwe: 3e6 });
  let last;
  for (let i = 0; i < 80; i++) last = guardian.sample({ rtt: 620, loss: 0, bwe: 3e6 });
  assert.equal(last.tier, '720p');
});

test('metered mode never goes above 360p, and reset starts a new call at full quality', () => {
  const guardian = createGuardian();
  const tiers = run(guardian, createLink({ rtt: 40, capacity: 5e6 }), 60, '720p', '360p');
  assert.ok(tiers.every((t) => t === '360p'));
  guardian.reset();
  assert.equal(guardian.sample({ rtt: 40, loss: 0, bwe: 3e6 }).tier, '720p');
});

test('the lock screen and PIN check are not part of the Teams page', () => {
  assert.ok(!/verifyPrivacyPin|teamux-privacy-lock|hasPrivacyPin/.test(source));
});

test('alone in a meeting: a low starting estimate does not lower the camera quality', () => {
  const guardian = createGuardian();
  for (let i = 0; i < 100; i++) {
    assert.equal(guardian.sample({ rtt: 60, loss: 0, bwe: 300000, limited: false }).tier, '720p');
  }
});

// test/canary.test.js
// Pure-Node tests for the selector canary (Teams DOM hook early warning).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { KNOWN_CANARY_FEATURES, isKnownCanaryFeature, createCanaryLogger } = require('../src/main/canary');

const PRELOAD_PATH = path.join(__dirname, '../src/preload/teams-preload.js');
// Normalise line endings: a Windows checkout (core.autocrlf) turns LF into CRLF.
const normaliseEol = (text) => text.replace(/\r\n?/g, '\n');
const PRELOAD_SRC = normaliseEol(fs.readFileSync(PRELOAD_PATH, 'utf8'));

// The factory lives in the sandboxed preload (which cannot require local modules), so extract it by its markers.
function loadCanaryFactory(source = PRELOAD_SRC) {
  const match = normaliseEol(source).match(/\/\/ BEGIN teamux-selector-canary\n([\s\S]*?)\/\/ END teamux-selector-canary/);
  assert.ok(match, 'selector canary markers not found in teams-preload.js');
  // eslint-disable-next-line no-new-func
  return new Function(`${match[1]}\nreturn createTeamuxSelectorCanary;`)();
}

const createTeamuxSelectorCanary = loadCanaryFactory();

test('canary factory is found in a CRLF (Windows checkout) copy of the preload too', () => {
  const crlfFactory = loadCanaryFactory(PRELOAD_SRC.replace(/\n/g, '\r\n'));
  const c = crlfFactory({ checks: [{ id: 'w', graceMs: 0, isExpected: () => true, isFound: () => false }] });
  assert.deepEqual(c.tick(), ['w']);
});

function makeClock() {
  let t = 0;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test('canary reports a missing hook only after its grace period, and only once', () => {
  const clock = makeClock();
  const lines = [];
  const reports = [];
  const canary = createTeamuxSelectorCanary({
    now: clock.now,
    log: (l) => lines.push(l),
    onReport: (c) => reports.push(c.id),
    checks: [{ id: 'app-bar', graceMs: 60000, isExpected: () => true, isFound: () => false }]
  });

  assert.deepEqual(canary.tick(), []);
  clock.advance(59999);
  assert.deepEqual(canary.tick(), []);
  clock.advance(1);
  assert.deepEqual(canary.tick(), ['app-bar']);
  clock.advance(120000);
  assert.deepEqual(canary.tick(), []);

  assert.deepEqual(reports, ['app-bar']);
  assert.deepEqual(lines, ['[Teamux Canary] app-bar: selector not found']);
  assert.deepEqual(canary.reported(), ['app-bar']);
});

test('canary resets its timer when the hook reappears or is no longer expected', () => {
  const clock = makeClock();
  let found = false;
  let expected = true;
  const canary = createTeamuxSelectorCanary({
    now: clock.now,
    checks: [{ id: 'call-controls', graceMs: 1000, isExpected: () => expected, isFound: () => found }]
  });

  canary.tick();
  clock.advance(900);
  found = true;
  canary.tick();
  found = false;
  clock.advance(200);
  assert.deepEqual(canary.tick(), [], 'timer must restart after the hook was seen again');

  clock.advance(900);
  expected = false;
  assert.deepEqual(canary.tick(), []);
  expected = true;
  clock.advance(200);
  assert.deepEqual(canary.tick(), [], 'timer must restart after the hook stopped being expected');
  clock.advance(1000);
  assert.deepEqual(canary.tick(), ['call-controls']);
});

test('canary never alarms when a check throws, and never alarms when nothing is expected', () => {
  const clock = makeClock();
  const canary = createTeamuxSelectorCanary({
    now: clock.now,
    checks: [
      { id: 'a', graceMs: 0, isExpected: () => true, isFound: () => { throw new Error('bad selector'); } },
      { id: 'b', graceMs: 0, isExpected: () => { throw new Error('boom'); }, isFound: () => false },
      { id: 'c', graceMs: 0, isExpected: () => false, isFound: () => false }
    ]
  });
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(canary.tick(), []);
    clock.advance(10000);
  }
});

test('canary grace override applies, and a failing log/report callback does not break ticking', () => {
  const clock = makeClock();
  const canary = createTeamuxSelectorCanary({
    now: clock.now,
    graceMs: () => 500,
    log: () => { throw new Error('log failed'); },
    onReport: () => { throw new Error('report failed'); },
    checks: [
      { id: 'x', graceMs: 60000, isExpected: () => true, isFound: () => false },
      { id: 'y', graceMs: 60000, isExpected: () => true, isFound: () => false }
    ]
  });
  canary.tick();
  clock.advance(500);
  assert.deepEqual(canary.tick(), ['x', 'y']);
});

test('canary factory is self-contained so it survives toString() injection into the page world', () => {
  // Re-create from its own source text with no surrounding scope, exactly as the preload injects it.
  const rebuilt = new Function(`return (${createTeamuxSelectorCanary.toString()});`)();
  const c = rebuilt({ checks: [{ id: 'z', graceMs: 0, isExpected: () => true, isFound: () => false }] });
  assert.deepEqual(c.tick(), ['z']);
  assert.match(PRELOAD_SRC, /\(\$\{initTeamuxPageHook\.toString\(\)\}\)\(\$\{createTeamuxSelectorCanary\.toString\(\)\}, \$\{createTeamuxNetworkGuardian\.toString\(\)\}\)/,
    'preload must pass the canary and guardian factories into the page hook');
});

test('preload canary check ids match the main-process allowlist', () => {
  const ids = Array.from(PRELOAD_SRC.matchAll(/^\s+id: '([a-z0-9-]+)',$/gm)).map((m) => m[1]).sort();
  assert.deepEqual(ids, [...KNOWN_CANARY_FEATURES].sort());
});

test('main-process canary logger accepts only known ids and logs each once', () => {
  const lines = [];
  const report = createCanaryLogger((l) => lines.push(l));
  assert.equal(report('app-bar'), true);
  assert.equal(report('app-bar'), false);
  assert.equal(report('call-controls'), true);
  assert.equal(report('not-a-feature'), false);
  assert.equal(report('<script>'), false);
  assert.equal(report(42), false);
  assert.equal(isKnownCanaryFeature('theme-layout'), true);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => l.startsWith('[Teamux Canary] ')));
});

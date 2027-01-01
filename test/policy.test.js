// test/policy.test.js - IT settings file
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPolicy, parsePolicy, policyCandidates } = require('../src/main/policy');

function fakeIo(files) {
  return {
    statSync(p) {
      if (!files[p]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return Object.assign({ uid: 0, mode: 0o100644, size: files[p].text.length, isFile: () => true }, files[p].stat);
    },
    readFileSync: (p) => files[p].text
  };
}
const linux = { platform: 'linux', env: {} };
const FILE = '/etc/teamux/policy.json';

test('accepts the three known settings', () => {
  const text = '{"sharedPcMode":true,"disableUpdates":true,"teamsUrl":"https://teams.cloud.microsoft/"}';
  assert.deepEqual(parsePolicy(text), { values: JSON.parse(text), errors: [] });
  assert.deepEqual(parsePolicy('\uFEFF' + text).errors, [], 'Notepad byte-order mark is fine');
});

test('reports unknown keys, wrong types and non-Teams addresses without applying them', () => {
  const r = parsePolicy('{"sharedPcMode":"yes","foo":1,"teamsUrl":"https://teams.cloud.microsoft.evil.com/","__proto__":{"x":1}}');
  assert.deepEqual(r.values, {});
  assert.equal(r.errors.length, 4);
  assert.equal(parsePolicy('{oops').errors.length, 1);
  assert.equal(parsePolicy('[]').errors.length, 1);
});

test('Linux: ignores a file that is not owned by root or is writable by others', () => {
  const text = '{"sharedPcMode":true}';
  assert.equal(loadPolicy(linux, fakeIo({ [FILE]: { text } })).values.sharedPcMode, true);
  for (const stat of [{ uid: 1000 }, { mode: 0o100666 }, { mode: 0o100664 }]) {
    const r = loadPolicy(linux, fakeIo({ [FILE]: { text, stat } }));
    assert.deepEqual(r.values, {});
    assert.equal(r.errors.length, 1);
  }
});

test('no file means no policy and no error', () => {
  assert.deepEqual(loadPolicy(linux, fakeIo({})), { path: null, values: {}, errors: [] });
});

test('Windows looks only under Program Files, never in user-writable ProgramData', () => {
  const list = policyCandidates({ platform: 'win32', env: { ProgramFiles: 'D:\\Program Files', ProgramData: 'C:\\ProgramData' } });
  assert.deepEqual(list, ['C:\\Program Files\\QuietByte\\Teamux\\policy.json', 'D:\\Program Files\\QuietByte\\Teamux\\policy.json']);
});

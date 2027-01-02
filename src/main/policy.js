// src/main/policy.js
// Optional settings file deployed by an IT department. Values in it win over the user's own
// settings and cannot be changed inside Teamux. Only locations that need administrator rights
// to write are read, so an ordinary user cannot create or edit the file.

const fs = require('fs');
const path = require('path');
const { isTeamsAppOrigin } = require('./security-policy');

const MAX_POLICY_BYTES = 64 * 1024;

const VALIDATORS = {
  sharedPcMode: (v) => typeof v === 'boolean',
  disableUpdates: (v) => typeof v === 'boolean',
  teamsUrl: (v) => typeof v === 'string' && isTeamsAppOrigin(v)
};

function policyCandidates(proc = process) {
  if (proc.platform === 'win32') {
    const roots = ['C:\\Program Files'];
    const fromEnv = proc.env && proc.env.ProgramFiles;
    if (fromEnv && !roots.includes(fromEnv)) roots.push(fromEnv);
    return roots.map((root) => path.win32.join(root, 'QuietByte', 'Teamux', 'policy.json'));
  }
  const list = ['/etc/teamux/policy.json'];
  // A strict snap cannot read the host's /etc; root can write here and the snap can read it.
  if (proc.env && proc.env.SNAP_NAME === 'teamux') list.push('/var/snap/teamux/common/policy.json');
  return list;
}

// Returns { values, errors }. Unknown keys and wrong types are reported, never guessed at.
function parsePolicy(text) {
  const values = {};
  const errors = [];
  let raw;
  try {
    raw = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch (_) {
    return { values, errors: ['The file is not valid JSON.'] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { values, errors: ['The file must contain one JSON object.'] };
  }
  for (const key of Object.keys(raw)) {
    if (!Object.prototype.hasOwnProperty.call(VALIDATORS, key)) {
      errors.push(`Unknown setting "${key.slice(0, 40)}".`);
    } else if (!VALIDATORS[key](raw[key])) {
      errors.push(`Invalid value for "${key}".`);
    } else {
      values[key] = raw[key];
    }
  }
  return { values, errors };
}

function loadPolicy(proc = process, io = fs) {
  for (const file of policyCandidates(proc)) {
    let stat;
    try {
      stat = io.statSync(file);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue;
      return { path: file, values: {}, errors: ['The file exists but cannot be read.'] };
    }
    if (proc.platform !== 'win32' && (stat.uid !== 0 || (stat.mode & 0o022) !== 0)) {
      return { path: file, values: {}, errors: ['Ignored: the file must be owned by root and not writable by others.'] };
    }
    if (!stat.isFile() || stat.size > MAX_POLICY_BYTES) {
      return { path: file, values: {}, errors: ['Ignored: not a regular file, or too large.'] };
    }
    try {
      return Object.assign({ path: file }, parsePolicy(io.readFileSync(file, 'utf8')));
    } catch (_) {
      return { path: file, values: {}, errors: ['The file exists but cannot be read.'] };
    }
  }
  return { path: null, values: {}, errors: [] };
}

module.exports = { loadPolicy, parsePolicy, policyCandidates };

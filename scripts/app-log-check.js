// scripts/app-log-check.js
// Starts the real Teamux app (signed out, fresh profile) for a short time and fails if its log shows
// blocked hosts, denied permissions, main-frame load failures, renderer crashes or fatal errors.
// Usage: xvfb-run -a node scripts/app-log-check.js [seconds]   (default 60)

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const electronPath = require('electron');
const ROOT = path.resolve(__dirname, '..');
const seconds = Number(process.argv[2]) || 60;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'teamux-app-log-'));

const BAD_PATTERNS = [
  /\[Teamux Security\] Blocked/,
  /\[Teamux Security\] Denied permission/,
  /\[Teamux\] Main frame failed to load/,
  /\[Teamux\] Renderer crashed/,
  /Fatal startup error/,
  /UnhandledPromiseRejection/,
  /\[Teamux Canary\]/
];

let output = '';
const child = spawn(electronPath, ['.', '--no-sandbox', `--user-data-dir=${userData}`], {
  cwd: ROOT,
  env: Object.assign({}, process.env, { ELECTRON_ENABLE_LOGGING: '1' })
});
child.stdout.on('data', (d) => { output += d.toString(); });
child.stderr.on('data', (d) => { output += d.toString(); });

let exitedEarly = false;
child.on('exit', () => { exitedEarly = true; });

setTimeout(() => {
  const stillRunning = !exitedEarly;
  try { child.kill('SIGTERM'); } catch (_) {}
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch (_) {}
    const lines = output.split(/\r?\n/);
    const bad = lines.filter((l) => BAD_PATTERNS.some((re) => re.test(l)));
    const loaded = lines.some((l) => l.includes('[Teamux] Loading Microsoft Teams'));
    const problems = [];
    if (!stillRunning) problems.push(`Teamux exited before ${seconds}s`);
    if (!loaded) problems.push('Teamux never logged "[Teamux] Loading Microsoft Teams"');
    for (const l of bad) problems.push(l.trim().slice(0, 240));
    const teamuxLines = lines.filter((l) => l.includes('[Teamux')).map((l) => l.trim().slice(0, 240));
    console.log(`TEAMUX APP LOG CHECK ${problems.length === 0 ? 'PASSED' : 'FAILED'}`);
    console.log(JSON.stringify({ seconds, teamuxLines, problems }, null, 2));
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
    process.exit(problems.length === 0 ? 0 : 1);
  }, 3000);
}, seconds * 1000);

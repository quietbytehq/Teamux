// scripts/lint.js
// Lightweight repository syntax, CSP, and theme/security hygiene checks (zero extra dependencies).

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, extFilter, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, extFilter, out);
    } else if (extFilter(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const jsFiles = [
  ...walkFiles(path.join(ROOT, 'src'), (n) => n.endsWith('.js')),
  ...walkFiles(path.join(ROOT, 'test'), (n) => n.endsWith('.js')),
  ...walkFiles(path.join(ROOT, 'scripts'), (n) => n.endsWith('.js'))
];

for (const file of jsFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

const htmlFiles = walkFiles(path.join(ROOT, 'src', 'ui'), (n) => n.endsWith('.html'));
for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  if (!html.includes('http-equiv="Content-Security-Policy"')) {
    throw new Error(`Missing CSP meta tag in ${path.relative(ROOT, file)}`);
  }
  if (/<(script|link|img|iframe)\b[^>]*\b(?:src|href)=["']https?:\/\//i.test(html)) {
    throw new Error(`External resource load in local UI file ${path.relative(ROOT, file)}`);
  }
}

console.log(`Lint passed: ${jsFiles.length} JS files syntax-checked, ${htmlFiles.length} UI HTML files CSP-verified.`);

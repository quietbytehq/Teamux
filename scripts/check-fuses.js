// scripts/check-fuses.js
// Reads the fuses back from a built Teamux binary, so a build cannot ship without them.
// Usage: node scripts/check-fuses.js [path to teamux / Teamux.exe]

const fs = require('fs');
const path = require('path');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

const FUSE_ON = 0x31; // '1' in the fuse wire

const EXPECTED = {
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true
};

const candidates = [process.argv[2], 'dist/linux-unpacked/teamux', 'dist/win-unpacked/Teamux.exe'].filter(Boolean);
const binary = candidates.map((p) => path.resolve(p)).find((p) => fs.existsSync(p));
if (!binary) {
  console.error('No built Teamux binary found. Build first, or pass its path.');
  process.exit(1);
}

getCurrentFuseWire(binary).then((wire) => {
  let bad = 0;
  for (const [name, want] of Object.entries(EXPECTED)) {
    const on = wire[FuseV1Options[name]] === FUSE_ON;
    if (on !== want) bad++;
    console.log(`${on === want ? 'ok  ' : 'BAD '} ${name} = ${on ? 'on' : 'off'}`);
  }
  console.log(bad ? 'FUSE CHECK FAILED' : 'FUSE CHECK PASSED');
  process.exit(bad ? 1 : 0);
}).catch((err) => { console.error(err); process.exit(1); });

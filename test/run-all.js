'use strict';
// Runs every offline test suite; then (if a server is reachable) the Night 0 replay.
const { spawnSync } = require('child_process');
const path = require('path');
let failed = false;
for (const f of ['parser.test.js', 'heldout.test.js', 'engine.test.js', 'edge.test.js']) {
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { stdio: 'inherit' });
  if (r.status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;

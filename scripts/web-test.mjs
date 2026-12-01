import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const checkedFiles = [
  'web/app.js',
  'web/prime-api.mjs',
  'web/backup-store.mjs',
  'web/prime-api.test.mjs',
  'scripts/web-server.mjs',
  'scripts/web-open.mjs',
  'scripts/web-restart.mjs',
  'scripts/prime-report.mjs',
  'scripts/web-operation.mjs',
];

for (const file of checkedFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout);
    process.exit(result.status ?? 1);
  }
}

const tests = spawnSync(process.execPath, ['--test', 'web/prime-api.test.mjs'], {
  cwd: root,
  encoding: 'utf8',
  stdio: 'inherit',
});
if (tests.status !== 0) process.exit(tests.status ?? 1);

const temp = await mkdtemp(path.join(os.tmpdir(), 'prime-web-server-test-'));
const port = 18000 + Math.floor(Math.random() * 20000);
const server = spawn(process.execPath, ['scripts/web-server.mjs'], {
  cwd: root,
  env: { ...process.env, PRIME_CONTROLLER_PORT: String(port), PRIME_CONTROLLER_DB: path.join(temp, 'state.sqlite') },
  stdio: 'ignore',
});

try {
  let response;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(300) });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.ok(response, 'web server should start');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Prime Controller/);
  const script = await fetch(`http://127.0.0.1:${port}/app.js`);
  assert.equal(script.status, 200);
  const app = await script.text();
  assert.doesNotMatch(app, /requestMIDIAccess|midiOutput/);
  assert.match(app, /connectPrime\(\{ automatic: true \}\)/);
  assert.match(app, /api\('\/api\/prime\/effects\/set'/);
  assert.match(app, /data-effect-state="\$\{targetState\}"/);
  assert.match(app, /pressFootswitch\(Number\(button\.dataset\.footSwitch\), button\.dataset\.effectState\)/);
  assert.match(app, /setEffectFromBrowser\(effect\.number, displayedEffectTarget/);
  assert.match(app, /result\.pending\.filter\(\(item\) => item\.status !== 'prepared' \|\| item\.progress\.length > 0\)/);
  assert.match(app, /function summarizeOperationError/);
  assert.doesNotMatch(app, /\$\{backup\.operationCount \? /);
  assert.match(app, /function refreshDeleteBackupControl/);
  assert.match(app, /el\('backup-select'\)\.addEventListener\('change', \(\) => \{\s*refreshDeleteBackupControl\(\);\s*void prepareRestore\(\);\s*\}\)/);
  assert.match(app, /const selectedTargetNote = state\.selectedTargetNote \?\? selectedSong\(\)\?\.roots\[state\.selectedRootIndex\]/);
  assert.match(app, /state\.selectedTargetNote = note/);
  assert.match(app, /rootSelect\.classList\.toggle\('has-selection'/);
  assert.match(app, /api\('\/api\/prime\/scene\/activate'/);
  assert.match(app, /api\('\/api\/prime\/footswitch\/press'/);
  assert.match(html, /id="footswitch-grid"/);
  assert.match(html, /id="delete-backup"/);
  assert.match(html, /id="delete-backup-note"/);
  assert.match(html, /Ordered roots · space separated/);
  assert.match(html, /placeholder="D# E F#"/);
  assert.match(html, /separated by spaces\. Example: G A G\./);
  assert.doesNotMatch(html, /id="prepare-restore"|id="midi-output"|Connect MIDI/);
  assert.match(app, /song\?\.roots\.join\(' '\)/);
  assert.match(app, /function normalizeRootEntry\(value\)/);
  assert.match(app, /el\('song-roots'\)\.addEventListener\('input'/);
  const rootNormalizerBody = app.match(/function normalizeRootEntry\(value\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(rootNormalizerBody, 'root entry normalizer should be available');
  const normalizeRootEntry = new Function('value', rootNormalizerBody);
  assert.equal(normalizeRootEntry('D#, E, F#'), 'D# E F#');
  assert.equal(normalizeRootEntry('D#,,  E F#'), 'D# E F#');
  const stylesheet = await fetch(`http://127.0.0.1:${port}/app.css`);
  assert.equal(stylesheet.status, 200);
  const css = await stylesheet.text();
  assert.match(css, /effect-target-on \.footswitch-action \{ color: #[0-9a-f]{6};/i);
  assert.match(css, /effect-target-off \.footswitch-action \{ color: #[0-9a-f]{6};/i);
  assert.match(css, /\.pending-operation > span \{ min-width: 0;/);
  assert.match(css, /\.delete-backup-note:not\(:empty\)/);
  assert.match(css, /\.pitch-pad\.selected-target/);
  assert.match(css, /\.pitch-pad\.playing-root/);
  assert.match(css, /\.root-field select\.has-selection/);
  console.log('Browser auto-connect, explicit effect targets, ON/OFF action colors, direct Wi-Fi controls, and local API bridge passed.');
} finally {
  server.kill('SIGTERM');
  await new Promise((resolve) => server.once('exit', resolve));
  await rm(temp, { recursive: true, force: true });
}

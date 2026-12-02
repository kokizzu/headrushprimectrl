import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BackupStore } from '../web/backup-store.mjs';

const root = process.cwd();
const checkedFiles = [
  'web/app.js',
  'web/prime-api.mjs',
  'web/backup-store.mjs',
  'web/prime-api.test.mjs',
  'scripts/web-server.mjs',
  'scripts/repo-publish.mjs',
  'scripts/android-ui-snapshot.mjs',
  'scripts/readme-screenshots.mjs',
  'scripts/android-setlist-ui-smoke.mjs',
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
const database = path.join(temp, 'state.sqlite');
const backupStore = new BackupStore(database);
const createBackupWithOperation = (rigName, status) => {
  const snapshot = { rigId: 'test-rig', rigName, firmware: 'test-fw', switches: {} };
  const backup = backupStore.createBackup(snapshot);
  const operationId = backupStore.createOperation({
    backupId: backup.id,
    kind: 'restore',
    rigId: snapshot.rigId,
    firmware: snapshot.firmware,
    before: snapshot,
    after: snapshot,
  });
  backupStore.updateOperation(operationId, { status, progress: [1] });
  return backup;
};
const partialBackups = [
  createBackupWithOperation('Partial one', 'partial'),
  createBackupWithOperation('Partial two', 'partial'),
];
const applyingBackup = createBackupWithOperation('Applying', 'applying');
backupStore.close();
const port = 18000 + Math.floor(Math.random() * 20000);
const server = spawn(process.execPath, ['scripts/web-server.mjs'], {
  cwd: root,
  env: { ...process.env, PRIME_CONTROLLER_PORT: String(port), PRIME_CONTROLLER_DB: database },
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
  const backupList = async () => await fetch(`http://127.0.0.1:${port}/api/backups`).then((result) => result.json());
  let backups = await backupList();
  for (const backup of partialBackups) {
    const listed = backups.backups.find((item) => item.id === backup.id);
    assert.equal(listed.canDelete, true);
    assert.equal(listed.hasPartialOperation, true);
  }
  assert.equal(backups.backups.find((item) => item.id === applyingBackup.id).canDelete, false);
  for (const backup of partialBackups) {
    const deleted = await fetch(`http://127.0.0.1:${port}/api/backups/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backupId: backup.id, confirm: backup.id }),
    });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).deleted, true);
    backups = await backupList();
  }
  assert.deepEqual(backups.backups.map((backup) => backup.id), [applyingBackup.id]);
  const protectedDeletion = await fetch(`http://127.0.0.1:${port}/api/backups/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupId: applyingBackup.id, confirm: applyingBackup.id }),
  });
  assert.equal(protectedDeletion.status, 400);
  assert.match((await protectedDeletion.json()).error, /applying operation/);
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Prime Controller/);
  assert.match(html, /id="delete-song" type="button" hidden/);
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
  assert.match(app, /function deleteEditedSong\(\)/);
  assert.match(app, /el\('delete-song'\)\.hidden = !song/);
  assert.match(app, /Unsaved edits will be discarded/);
  assert.doesNotMatch(app, /\$\{backup\.operationCount \? /);
  assert.match(app, /function refreshDeleteBackupControl/);
  assert.match(app, /backup\.hasPartialOperation/);
  assert.match(app, /This backup is the recovery point for a partial operation/);
  assert.match(app, /permanently removes the saved snapshot and operation progress/);
  assert.match(app, /Protected while an operation is applying or interrupted/);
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
  assert.match(css, /\.song-card\.selected \{[^}]*border-color: var\(--accent\);[^}]*box-shadow:/);
  assert.match(css, /\.pitch-pad\.selected-target/);
  assert.match(css, /\.pitch-pad\.playing-root/);
  assert.match(css, /\.root-field select\.has-selection/);
  console.log('Sequential partial-backup deletion, active-operation protection, browser controls, and local API bridge passed.');
} finally {
  server.kill('SIGTERM');
  await new Promise((resolve) => server.once('exit', resolve));
  await rm(temp, { recursive: true, force: true });
}

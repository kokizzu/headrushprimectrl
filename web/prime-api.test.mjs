import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BackupStore } from './backup-store.mjs';
import { buildOverwrite, isFullSizePrimeName, normalizeHost, NOTE_NAMES, PITCH_PAD_NOTES, recallTarget, semitoneOffset, stableStringify } from './prime-api.mjs';

function sceneState(label) {
  return {
    label,
    blocks: [
      { slot: 1, blockId: 'Compressor', presetId: 'Comp preset', mode: 1 },
      { slot: 2, blockId: 'Drop Tune', presetId: '+ Down 5', mode: 1 },
      { slot: 3, blockId: 'Up Tune', presetId: '+ Up 2', mode: 2 },
      { slot: 4, blockId: 'Delay', presetId: 'Delay preset', mode: 1 },
    ],
    midiActions: [],
    midiOutPresetName: `MIDI ${label}`,
    macroColour: 3,
    doubleSwitch: 0,
    pathSwitch: 0,
  };
}

function fixtureSnapshot() {
  const switches = {};
  for (let scene = 1; scene <= 8; scene++) {
    switches[scene] = {
      userLabel: `User ${scene}`,
      mode: 2,
      module: 'Scene',
      operation: 'Toggle',
      numberOfStates: 2,
      activeState: scene % 2,
      a: sceneState(`A${scene}`),
      b: sceneState(`B${scene}`),
    };
  }
  return { deviceName: 'HeadRush Prime', rigId: 'rig-1', rigName: 'Test rig', firmware: '5.2.0', switches };
}

test('Prime hosts are restricted to local names and private IPv4 addresses', () => {
  assert.equal(normalizeHost('http://headrushprime.local/'), 'headrushprime.local');
  assert.equal(normalizeHost('192.168.1.42'), '192.168.1.42');
  assert.throws(() => normalizeHost('public.example.com'));
  assert.throws(() => normalizeHost('192.168.1.42/path'));
});

test('full-size Prime identifiers accept the firmware suffix without matching other models', () => {
  assert.equal(isFullSizePrimeName('HeadRush Prime'), true);
  assert.equal(isFullSizePrimeName('HeadRush Prime_5520'), true);
  assert.equal(isFullSizePrimeName('HeadRush Flex Prime'), false);
  assert.equal(isFullSizePrimeName('HeadRush Prime Core'), false);
});

test('pitch offsets and scene positions cover all chromatic notes', () => {
  assert.deepEqual(PITCH_PAD_NOTES, ['D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', 'C', 'C#']);
  assert.deepEqual(NOTE_NAMES.map((note) => semitoneOffset(note, 'G')), [5, 6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4]);
  assert.deepEqual(recallTarget('D#', 'G'), { note: 'D#', offset: -4, scene: 1, side: 'B' });
  assert.deepEqual(recallTarget('G', 'G'), { note: 'G', offset: 0, scene: 3, side: 'B' });
  assert.deepEqual(recallTarget('C#', 'G'), { note: 'C#', offset: 6, scene: 6, side: 'B' });
});

test('pitch overwrite auto-detects two tuner slots and generates labels and preset names', () => {
  const before = fixtureSnapshot();
  const after = buildOverwrite(before, 'G');
  assert.deepEqual(after.switches[7], before.switches[7]);
  assert.deepEqual(after.switches[8], before.switches[8]);
  assert.deepEqual(Array.from({ length: 6 }, (_, index) => after.switches[index + 1].userLabel), ['D/D#', 'E/F', 'F#/G', 'G#/A', 'A#/B', 'C/C#']);
  assert.equal(after.switches[1].a.label, 'D/D#');
  assert.equal(after.switches[1].b.label, 'D/D#');
  assert.equal(after.switches[1].a.blocks[1].presetId, '+ Down 5');
  assert.equal(after.switches[1].a.blocks[1].mode, 1);
  assert.equal(after.switches[1].a.blocks[2].mode, 2);
  assert.equal(after.switches[6].b.blocks[2].presetId, '+ Up 6');
  assert.equal(after.switches[6].b.blocks[2].mode, 1);
  assert.equal(after.switches[3].b.blocks[1].mode, 2);
  assert.equal(after.switches[3].b.blocks[2].mode, 2);
  assert.equal(after.switches[1].a.blocks[0].mode, 0);
  assert.equal(after.switches[1].a.midiOutPresetName, before.switches[1].a.midiOutPresetName);
});

test('pitch overwrite refuses missing or inconsistent tuner slots', () => {
  const before = fixtureSnapshot();
  before.switches[2].a.blocks[1].blockId = 'Empty Slot';
  before.switches[2].b.blocks[1].blockId = 'Empty Slot';
  assert.throws(() => buildOverwrite(before, 'G'), /Drop Tune must appear/);
});

test('compressed SQLite backup and operation state reopen exactly', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'prime-controller-test-'));
  const filename = path.join(directory, 'state.sqlite');
  const before = fixtureSnapshot();
  const after = buildOverwrite(before, 'G');
  try {
    const store = new BackupStore(filename);
    const backup = store.createBackup(before);
    assert.deepEqual(store.getBackup(backup.id).snapshot, before);
    const operationId = store.createOperation({ backupId: backup.id, kind: 'overwrite', rigId: before.rigId, firmware: before.firmware, before, after });
    store.updateOperation(operationId, { status: 'applying', progress: [1, 2], verified: [1, 2] });
    store.close();

    const reopened = new BackupStore(filename);
    assert.deepEqual(reopened.getBackup(backup.id).snapshot, before);
    const operation = reopened.getOperation(operationId);
    assert.equal(operation.status, 'applying');
    assert.deepEqual(operation.progress, [1, 2]);
    assert.equal(stableStringify(operation.after), stableStringify(after));
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

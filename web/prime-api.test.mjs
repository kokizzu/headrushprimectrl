import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BackupStore } from './backup-store.mjs';
import {
  buildOverwrite,
  changedSceneSwitches,
  detectEffectSwitchTargets,
  effectActionFor,
  equalSceneSnapshot,
  isPrimeHostUnreachable,
  isFullSizePrimeName,
  normalizeHost,
  NOTE_NAMES,
  PITCH_PAD_NOTES,
  primeHostCandidates,
  PrimeRemoteClient,
  recallTarget,
  sceneSnapshotMismatch,
  semitoneOffset,
  stableStringify,
} from './prime-api.mjs';

function sceneState(label) {
  return {
    label,
    blocks: [
      { slot: 1, blockId: 'Compressor', presetId: 'Comp preset', mode: 1 },
      { slot: 2, blockId: 'Drop Tune', presetId: '+ Down 5', mode: 1 },
      { slot: 3, blockId: 'Up Tune', presetId: '+ Up 2', mode: 2 },
      { slot: 4, blockId: 'Delay', presetId: 'Delay preset', mode: 1 },
      { slot: 5, blockId: 'Acoust Sim', presetId: null, mode: 0 },
      { slot: 6, blockId: 'D1 Dist', presetId: null, mode: 0 },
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

test('the browser only falls back from the Prime mDNS name on a reachability failure', () => {
  assert.deepEqual(primeHostCandidates('headrushprime.local'), ['headrushprime.local']);
  assert.deepEqual(primeHostCandidates('headrushprime.local', 'prime-alt.local'), ['headrushprime.local', 'prime-alt.local']);
  assert.deepEqual(primeHostCandidates('192.168.1.42'), ['192.168.1.42']);
  assert.equal(isPrimeHostUnreachable(new Error('Could not reach headrushprime.local: getaddrinfo ENOTFOUND')), true);
  assert.equal(isPrimeHostUnreachable(new Error('Prime requires on-pedal approval')), false);
  assert.equal(isPrimeHostUnreachable(new Error('Prime Remote returned HTTP 403')), false);
});

test('full-size Prime identifiers accept the firmware suffix without matching other models', () => {
  assert.equal(isFullSizePrimeName('HeadRush Prime'), true);
  assert.equal(isFullSizePrimeName('HeadRush Prime_5520'), true);
  assert.equal(isFullSizePrimeName('HeadRush Flex Prime'), false);
  assert.equal(isFullSizePrimeName('HeadRush Prime Core'), false);
});

test('Prime reads tolerate idle delays and retry once without replaying writes', async () => {
  let readAttempts = 0;
  const readClient = new PrimeRemoteClient('192.168.1.50', async (_url, { signal }) => {
    readAttempts++;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 2500);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ warm: true }) };
  });
  assert.deepEqual(await readClient.properties('/Evil/Gui'), { warm: true });
  assert.equal(readAttempts, 1);

  let bodyAttempts = 0;
  const bodyRetryClient = new PrimeRemoteClient('192.168.1.50', async () => {
    bodyAttempts++;
    return {
      ok: true,
      status: 200,
      text: async () => {
        if (bodyAttempts === 1) throw new Error('socket timeout while reading response');
        return JSON.stringify({ bodyRecovered: true });
      },
    };
  });
  assert.deepEqual(await bodyRetryClient.properties('/Evil/Gui'), { bodyRecovered: true });
  assert.equal(bodyAttempts, 2);

  let retryAttempts = 0;
  const retryClient = new PrimeRemoteClient('192.168.1.50', async () => {
    retryAttempts++;
    if (retryAttempts === 1) throw new Error('socket timeout after idle');
    return { ok: true, status: 200, text: async () => JSON.stringify({ reconnected: true }) };
  });
  assert.deepEqual(await retryClient.properties('/Evil/Gui'), { reconnected: true });
  assert.equal(retryAttempts, 2);

  let writeAttempts = 0;
  const writeClient = new PrimeRemoteClient('192.168.1.50', async () => {
    writeAttempts++;
    throw new Error('request timed out');
  });
  await assert.rejects(writeClient.putProperties('/Evil/Engine/FootSwitch', { SceneActive1: true }), /Could not reach/);
  assert.equal(writeAttempts, 1);
});

test('pitch offsets and scene positions cover all chromatic notes', () => {
  assert.deepEqual(PITCH_PAD_NOTES, ['D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', 'C', 'C#']);
  assert.deepEqual(NOTE_NAMES.map((note) => semitoneOffset(note, 'G')), [5, 6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4]);
  assert.deepEqual(recallTarget('D#', 'G'), { note: 'D#', offset: -4, scene: 1, switchNumber: 1, side: 'B' });
  assert.deepEqual(recallTarget('G', 'G'), { note: 'G', offset: 0, scene: 3, switchNumber: 3, side: 'B' });
  assert.deepEqual(recallTarget('C#', 'G'), { note: 'C#', offset: 6, scene: 6, switchNumber: 7, side: 'B' });
});

const effectSlots = [
  { number: 2, name: 'Drop Tune', state: 'OFF' },
  { number: 3, name: 'Up Tune', state: 'OFF' },
  { number: 5, name: 'Acoust Sim', state: 'OFF' },
  { number: 6, name: 'D1 Dist', state: 'OFF' },
  { number: 7, name: 'DC Distort', state: 'OFF' },
];
const effectTargets = detectEffectSwitchTargets({ slots: effectSlots });

test('pitch overwrite resets every pair to A, colors A green/B lime, and assigns switches 4 and 8', () => {
  const before = fixtureSnapshot();
  const after = buildOverwrite(before, 'G', effectTargets);
  assert.deepEqual(Array.from({ length: 3 }, (_, index) => after.switches[index + 1].userLabel), ['D/D#', 'E/F', 'F#/G']);
  assert.deepEqual([after.switches[5].userLabel, after.switches[6].userLabel, after.switches[7].userLabel], ['G#/A', 'A#/B', 'C/C#']);
  assert.equal(after.switches[4].mode, 0);
  assert.equal(after.switches[4].numberOfStates, 1);
  assert.equal(after.switches[4].module, 'Acoust Sim');
  assert.equal(after.switches[4].operation, 'On');
  assert.equal(after.switches[4].userLabel, 'Acoust Sim');
  assert.equal(after.switches[8].mode, 0);
  assert.equal(after.switches[8].numberOfStates, 1);
  assert.equal(after.switches[8].module, 'D1 Dist');
  assert.equal(after.switches[8].userLabel, 'D1 Dist');
  assert.equal(after.switches[1].a.label, 'D/D#');
  assert.equal(after.switches[1].b.label, 'D/D#');
  assert.equal(after.switches[1].a.blocks[1].presetId, '+ Down 5');
  assert.equal(after.switches[1].a.blocks[1].mode, 1);
  assert.equal(after.switches[1].a.blocks[2].mode, 2);
  assert.equal(after.switches[7].b.blocks[2].presetId, '+ Up 6');
  assert.equal(after.switches[6].b.blocks[2].mode, 1);
  assert.equal(after.switches[3].b.blocks[1].mode, 2);
  assert.equal(after.switches[3].b.blocks[2].mode, 2);
  for (const switchNumber of [1, 2, 3, 5, 6, 7]) {
    assert.equal(after.switches[switchNumber].a.macroColour, 1);
    assert.equal(after.switches[switchNumber].b.macroColour, 2);
  }
  assert.equal(after.switches[1].a.blocks[0].mode, 0);
  assert.equal(after.switches[1].a.midiOutPresetName, before.switches[1].a.midiOutPresetName);
  for (const switchNumber of [1, 2, 3, 5, 6, 7]) assert.equal(after.switches[switchNumber].activeState, 0);
  assert.deepEqual(changedSceneSwitches(before, after), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('pitch overwrite refuses missing or inconsistent tuner slots', () => {
  const before = fixtureSnapshot();
  before.switches[2].a.blocks[1].blockId = 'Empty Slot';
  before.switches[2].b.blocks[1].blockId = 'Empty Slot';
  assert.throws(() => buildOverwrite(before, 'G', effectTargets), /Drop Tune must appear/);
});

test('first distortion target is selected by effect-chain order', () => {
  assert.deepEqual(effectTargets, {
    acousticSim: { slot: 5, name: 'Acoust Sim' },
    firstDistortion: { slot: 6, name: 'D1 Dist' },
  });
  assert.throws(() => detectEffectSwitchTargets({ slots: [{ number: 1, name: 'Acoust Sim', state: 'OFF' }] }), /No distortion/);
});

test('scene snapshots compare remembered scene sides and report assignment mismatches', () => {
  const expected = fixtureSnapshot();
  const actual = structuredClone(expected);
  actual.switches[2].activeState = 1;
  assert.equal(equalSceneSnapshot(expected, actual), false);
  assert.match(sceneSnapshotMismatch(expected, actual), /switch 2 activeState/);
  actual.switches[2].activeState = expected.switches[2].activeState;
  actual.switches[4].module = 'Wrong effect';
  assert.equal(equalSceneSnapshot(expected, actual), false);
  assert.match(sceneSnapshotMismatch(expected, actual), /switch 4 module/);
});

test('latch switch verification ignores scene states that the mode does not use', () => {
  const expected = fixtureSnapshot();
  const actual = structuredClone(expected);
  for (const snapshot of [expected, actual]) {
    snapshot.switches[4].mode = 0;
    snapshot.switches[4].module = 'Acoust Sim';
    snapshot.switches[4].operation = 'On';
    snapshot.switches[4].userLabel = 'Acoust Sim';
  }
  actual.switches[4].a.label = 'Acoust Sim';
  actual.switches[4].b.label = 'Acoust Sim';
  assert.equal(equalSceneSnapshot(expected, actual), true);
  actual.switches[4].module = 'Other effect';
  assert.equal(equalSceneSnapshot(expected, actual), false);
});

test('compressed SQLite backup and operation state reopen exactly', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'prime-controller-test-'));
  const filename = path.join(directory, 'state.sqlite');
  const before = fixtureSnapshot();
  const after = buildOverwrite(before, 'G', effectTargets);
  try {
    const store = new BackupStore(filename);
    const backup = store.createBackup(before);
    const duplicate = store.createBackup(before);
    assert.equal(duplicate.id, backup.id);
    assert.equal(duplicate.reused, true);
    assert.deepEqual(store.getBackup(backup.id).snapshot, before);
    const restorePreviewId = store.createOperation({ backupId: backup.id, kind: 'restore', rigId: before.rigId, firmware: before.firmware, before, after: before });
    assert.equal(store.listPendingOperations().some((operation) => operation.id === restorePreviewId), true);
    assert.equal(store.listBackups()[0].operationCount, 0);
    const operationId = store.createOperation({ backupId: backup.id, kind: 'overwrite', rigId: before.rigId, firmware: before.firmware, before, after });
    assert.equal(store.listPendingOperations().some((operation) => operation.id === operationId), true);
    store.updateOperation(operationId, { status: 'applying', progress: [1, 2], verified: [1, 2] });
    const pendingIds = store.listPendingOperations().map((operation) => operation.id);
    assert.equal(pendingIds.includes(operationId), true);
    assert.equal(pendingIds.includes(restorePreviewId), true);
    store.close();

    const reopened = new BackupStore(filename);
    assert.deepEqual(reopened.getBackup(backup.id).snapshot, before);
    const operation = reopened.getOperation(operationId);
    assert.equal(operation.status, 'applying');
    assert.deepEqual(operation.progress, [1, 2]);
    assert.equal(stableStringify(operation.after), stableStringify(after));
    const partial = reopened.updateOperation(operationId, { status: 'partial', progress: [1, 2], verified: [1, 2] });
    assert.equal(partial.status, 'partial');
    assert.equal(reopened.listBackups().find((row) => row.id === backup.id).canDelete, true);
    assert.equal(reopened.listBackups().find((row) => row.id === backup.id).hasPartialOperation, true);
    reopened.updateOperation(operationId, { status: 'applied' });
    assert.equal(reopened.listBackups().find((row) => row.id === backup.id).canDelete, true);
    assert.equal(reopened.listBackups().find((row) => row.id === backup.id).hasPartialOperation, false);
    assert.equal(reopened.deleteBackup(backup.id).deleted, true);
    assert.equal(reopened.getBackup(backup.id), null);
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('partial recovery backups can be deleted one by one while active operations stay protected', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'prime-backup-delete-test-'));
  const filename = path.join(directory, 'state.sqlite');
  const base = fixtureSnapshot();
  const snapshots = ['partial one', 'applying', 'partial two'].map((rigName) => ({ ...base, rigName }));
  try {
    const store = new BackupStore(filename);
    const backups = snapshots.map((snapshot) => store.createBackup(snapshot));
    const operations = backups.map((backup, index) => store.createOperation({
      backupId: backup.id,
      kind: 'restore',
      rigId: snapshots[index].rigId,
      firmware: snapshots[index].firmware,
      before: snapshots[index],
      after: snapshots[index],
    }));
    store.updateOperation(operations[0], { status: 'partial', progress: [1] });
    store.updateOperation(operations[1], { status: 'applying', progress: [1] });
    store.updateOperation(operations[2], { status: 'partial', progress: [1, 2] });

    const rows = store.listBackups();
    assert.equal(rows.find((row) => row.id === backups[0].id).canDelete, true);
    assert.equal(rows.find((row) => row.id === backups[0].id).hasPartialOperation, true);
    assert.equal(rows.find((row) => row.id === backups[1].id).canDelete, false);
    assert.equal(rows.find((row) => row.id === backups[2].id).canDelete, true);
    assert.equal(rows.find((row) => row.id === backups[2].id).hasPartialOperation, true);

    assert.equal(store.deleteBackup(backups[1].id).deleted, false);
    assert.equal(store.deleteBackup(backups[0].id).deleted, true);
    assert.equal(store.listBackups().some((row) => row.id === backups[2].id), true);
    assert.equal(store.listBackups().find((row) => row.id === backups[2].id).canDelete, true);
    assert.equal(store.deleteBackup(backups[2].id).deleted, true);
    assert.deepEqual(store.listBackups().map((row) => row.id), [backups[1].id]);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function mockPrime({ sceneFeedback = true, activeFeedback = true, createStateAfterReads = 0 } = {}) {
  const moduleTypes = ['Empty', 'Drop Tune', 'Up Tune', 'Empty', 'Acoust Sim', 'D1 Dist', 'DC Distort', 'Empty', 'Flanger', 'AIR Reverb', 'Chorus', 'Amp', 'Cab', 'Volume'];
  const chain = Object.fromEntries(moduleTypes.map((_, index) => [`ModuleType${index + 1}`, index]));
  const blocks = Object.fromEntries(moduleTypes.map((name) => [name.replaceAll(' ', '_'), { Bypass: ['Drop Tune', 'Up Tune', 'Acoust Sim', 'D1 Dist', 'DC Distort', 'Flanger', 'AIR Reverb', 'Chorus'].includes(name) }]));
  const footswitch = {
    LastScene: -1,
    LastSceneState: 0,
  };
  let pendingStateCreation = null;
  for (let number = 1; number <= 8; number++) {
    footswitch[`ModeNew${number}`] = number === 4 || number === 8 ? 0 : 2;
    footswitch[`Module${number}`] = number === 4 ? 'Chorus' : number === 8 ? 'AIR Reverb' : 'Drop Tune';
    footswitch[`Operation${number}`] = 'On';
    footswitch[`UserFootSwitchText${number}`] = `Old ${number}`;
    footswitch[`SceneNumberOfStates${number}`] = [1, 2, 3, 5, 6, 7].includes(number) ? 2 : 1;
    footswitch[`SceneState${number}`] = 0;
    footswitch[`SceneActive${number}`] = false;
    footswitch[`MacroColour${number}`] = 3;
    footswitch[`State2MacroColour${number}`] = 3;
    footswitch[`SceneDoubleSwitch${number}`] = 0;
    footswitch[`ScenePathSwitch${number}`] = 0;
    footswitch[`State2SceneDoubleSwitch${number}`] = 0;
    footswitch[`State2ScenePathSwitch${number}`] = 0;
    footswitch[`SceneMIDIOut${number}`] = '--';
    footswitch[`State2SceneMIDIOut${number}`] = '--';
    for (let slot = 1; slot <= 14; slot++) {
      const effect = moduleTypes[slot - 1] || 'Empty';
      footswitch[`Scene${number}_${slot}_Effect`] = effect;
      footswitch[`Scene${number}_${slot}_Mode`] = 0;
      footswitch[`Scene${number}Slot${slot}Preset`] = 'No Preset';
      footswitch[`State2Scene${number}_${slot}_Effect`] = effect;
      footswitch[`State2Scene${number}_${slot}_Mode`] = 0;
      footswitch[`State2Scene${number}Slot${slot}Preset`] = 'No Preset';
    }
  }
  const calls = [];
  const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const endpoint = url.pathname.replace('/api/v1', '');
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ endpoint, method, body });
    if (endpoint === '/object-properties/Evil/Gui') return response({ DeviceName: 'HeadRush Prime_5520', AppVersion: 'test-fw' });
    if (endpoint === '/object-properties/Evil/API/Rigs') return response({ loadedID: 'rig-1', loadedName: 'Mock rig' });
    if (endpoint === '/object-properties/Evil/API/Blocks') return response({ ModuleTypes: moduleTypes });
    if (endpoint === '/object-properties/Evil/Engine/Patch/Chain') return response(chain);
    if (endpoint === '/object-properties/Evil/Engine/FootSwitch') {
      if (method === 'PUT') {
        const wasActive = Object.fromEntries(Array.from({ length: 8 }, (_, index) => {
          const number = index + 1;
          return [number, footswitch[`SceneActive${number}`] === true];
        }));
        const pendingCountKey = pendingStateCreation && `SceneNumberOfStates${pendingStateCreation.scene}`;
        const delayedCount = pendingStateCreation?.scene && body[pendingCountKey] === 2 && pendingStateCreation.remaining !== 0;
        Object.assign(footswitch, delayedCount ? { ...body, [pendingCountKey]: footswitch[pendingCountKey] } : body);
        if (pendingStateCreation?.scene && body[pendingCountKey] === 2) {
          pendingStateCreation.waitingForCount = true;
          if (!delayedCount) pendingStateCreation = null;
        } else if (pendingStateCreation?.scene && body[pendingCountKey] === 1) {
          pendingStateCreation = null;
        }
        for (let number = 1; number <= 8; number++) if (`SceneState${number}` in body && footswitch[`SceneActive${number}`] === true && sceneFeedback) {
          footswitch.LastScene = number - 1;
          footswitch.LastSceneState = footswitch[`SceneState${number}`];
        }
        for (let number = 1; number <= 8; number++) if (body[`SceneActive${number}`] === true && !wasActive[number]) {
          if (footswitch.LastScene !== number - 1) footswitch[`SceneState${number}`] = 0;
          for (let active = 1; active <= 8; active++) footswitch[`SceneActive${active}`] = activeFeedback && active === number;
          if (sceneFeedback) {
            footswitch.LastScene = number - 1;
            footswitch.LastSceneState = footswitch[`SceneState${number}`];
          }
        }
        return response({});
      }
      if (pendingStateCreation?.waitingForCount && pendingStateCreation.remaining >= 0) {
        pendingStateCreation.remaining--;
        if (pendingStateCreation.remaining < 0) {
          footswitch[`SceneNumberOfStates${pendingStateCreation.scene}`] = 2;
          pendingStateCreation = null;
        }
      }
      return response(footswitch);
    }
    if (endpoint.startsWith('/object-properties/Evil/Engine/Patch/')) {
      const name = decodeURIComponent(endpoint.slice('/object-properties/Evil/Engine/Patch/'.length)).replaceAll('/', '_');
      const properties = blocks[name];
      if (!properties) return response({}, 404);
      if (method === 'PUT') Object.assign(properties, body);
      return response(properties);
    }
    if (endpoint.startsWith('/object-method/Evil/Engine/FootSwitch/')) {
      if (endpoint.endsWith('/createNewSceneState')) {
        const scene = Number(body.arguments?.[0]) + 1;
        if (footswitch[`ModeNew${scene}`] !== 2) return response({ methodReturnValue: false });
        pendingStateCreation = { scene, remaining: createStateAfterReads, waitingForCount: false };
        return response({ methodReturnValue: true });
      }
      return response({ methodReturnValue: true });
    }
    if (endpoint === '/object-method/Evil/API/Rigs/saveRig') return response({ methodReturnValue: true });
    return response({ error: `Unexpected ${method} ${endpoint}` }, 404);
  };
  return { client: new PrimeRemoteClient('192.168.1.50', fetchImpl), calls, footswitch, blocks };
}

test('browser direct effect control sets a requested state and confirms it by readback', async () => {
  const mock = mockPrime();
  const connection = await mock.client.connect();
  const result = await mock.client.setEffectState(5, 'ON', connection.rigId);

  assert.equal(mock.blocks.Acoust_Sim.Bypass, false);
  assert.equal(result.slot.name, 'Acoust Sim');
  assert.equal(result.slot.state, 'ON');
  assert.equal(result.changed, true);
});

test('footswitch action labels name the state they will set', () => {
  assert.deepEqual(effectActionFor('ON'), { desiredState: 'OFF', label: 'Turn off', tone: 'off' });
  assert.deepEqual(effectActionFor('OFF'), { desiredState: 'ON', label: 'Turn on', tone: 'on' });
  assert.equal(effectActionFor('UNKNOWN'), null);
});

test('explicit footswitch target stays put when hardware already reached that state', async () => {
  const mock = mockPrime();
  const connection = await mock.client.connect();
  const result = await mock.client.setEffectState(5, 'OFF', connection.rigId);

  assert.equal(result.slot.state, 'OFF');
  assert.equal(result.changed, false);
  assert.equal(mock.calls.some((call) => call.method === 'PUT' && call.endpoint === '/object-properties/Evil/Engine/Patch/Acoust_Sim'), false);
});

test('browser scene recall activates the target switch and confirms the requested side', async () => {
  const mock = mockPrime();
  const result = await mock.client.activateSceneState(7, 'B', 'rig-1');

  assert.equal(result.confirmed, true);
  assert.equal(mock.footswitch.SceneState7, 1);
  assert.equal(mock.footswitch.SceneActive7, true);
  assert.equal(mock.footswitch.LastScene, 6);
  assert.deepEqual(mock.calls.filter((call) => call.method === 'PUT' && call.endpoint === '/object-properties/Evil/Engine/FootSwitch').map((call) => call.body), [
    { SceneActive7: false },
    { SceneActive7: true },
    { SceneState7: 1 },
  ]);
});

test('browser scene recall selects the requested side after a new switch starts on A', async () => {
  const mock = mockPrime();
  mock.footswitch.SceneState7 = 1;
  mock.footswitch.LastScene = 0;
  mock.footswitch.LastSceneState = 1;
  mock.footswitch.SceneActive1 = true;

  const result = await mock.client.activateSceneState(7, 'B', 'rig-1');

  assert.equal(result.confirmed, true);
  assert.equal(mock.footswitch.SceneState7, 1);
  assert.equal(mock.footswitch.LastScene, 6);
  assert.deepEqual(mock.calls.filter((call) => call.method === 'PUT' && call.endpoint === '/object-properties/Evil/Engine/FootSwitch').map((call) => call.body), [
    { SceneActive7: false },
    { SceneActive7: true },
    { SceneState7: 1 },
  ]);
});

test('browser scene recall changes sides on the already active switch and confirms readback', async () => {
  const mock = mockPrime();
  mock.footswitch.SceneState1 = 0;
  mock.footswitch.LastScene = 0;
  mock.footswitch.LastSceneState = 0;
  mock.footswitch.SceneActive1 = true;

  const result = await mock.client.activateSceneState(1, 'B', 'rig-1');

  assert.equal(result.confirmed, true);
  assert.equal(mock.footswitch.SceneState1, 1);
  assert.equal(mock.footswitch.LastSceneState, 1);
  assert.deepEqual(mock.calls.filter((call) => call.method === 'PUT' && call.endpoint === '/object-properties/Evil/Engine/FootSwitch').map((call) => call.body), [
    { SceneState1: 1 },
  ]);
});

test('browser scene recall does not retry or claim confirmation when active feedback is unavailable', async () => {
  const mock = mockPrime({ sceneFeedback: false, activeFeedback: false });
  const result = await mock.client.activateSceneState(1, 'B', 'rig-1');

  assert.equal(result.confirmed, false);
  assert.equal(result.stateReadback, false);
  assert.match(result.message, /no scene-side change was sent/);
  assert.equal(mock.calls.filter((call) => call.endpoint === '/object-properties/Evil/Engine/FootSwitch' && call.method === 'PUT').length, 2);
});

test('browser footswitch press confirms the active state from Prime scene readback', async () => {
  const mock = mockPrime({ sceneFeedback: false });
  const result = await mock.client.pressFootswitch(7, 'rig-1');

  assert.equal(result.confirmed, true);
  assert.equal(result.side, 'A');
  assert.equal(result.evidence, 'scene-active-and-state-readback');
  const secondPress = await mock.client.pressFootswitch(7, 'rig-1');
  assert.equal(secondPress.confirmed, true);
  assert.equal(secondPress.side, 'B');
  assert.equal(mock.footswitch.SceneState7, 1);
});

test('scene assignment writes configure switch 4 and 8 as latching effect controls and add pitch on 7', async () => {
  const mock = mockPrime();
  mock.footswitch.SceneState7 = 1;
  const before = await mock.client.readScenes();
  const effects = await mock.client.readEffects();
  const after = buildOverwrite(before, 'G', detectEffectSwitchTargets(effects));

  assert.equal(await mock.client.writeScene(4, after.switches[4]), true);
  assert.equal(await mock.client.writeScene(8, after.switches[8]), true);
  assert.equal(await mock.client.writeScene(7, after.switches[7]), true);
  assert.equal(mock.footswitch.ModeNew4, 0);
  assert.equal(mock.footswitch.Module4, 'Acoust Sim');
  assert.equal(mock.footswitch.Operation4, 'On');
  assert.equal(mock.footswitch.ModeNew8, 0);
  assert.equal(mock.footswitch.Module8, 'D1 Dist');
  assert.equal(mock.footswitch.ModeNew7, 2);
  assert.equal(mock.footswitch.UserFootSwitchText7, 'C/C#');
  assert.equal(mock.footswitch.MacroColour7, 1);
  assert.equal(mock.footswitch.State2MacroColour7, 2);
  assert.equal(mock.footswitch.SceneState7, 0);
});

test('scene writer converts a toggle into a scene before creating state B', async () => {
  const mock = mockPrime();
  mock.footswitch.ModeNew7 = 0;
  mock.footswitch.SceneNumberOfStates7 = 1;
  const snapshot = await mock.client.readScenes();
  const configuration = { ...snapshot.switches[7], mode: 2, numberOfStates: 2, userLabel: 'C/C#' };

  assert.equal(await mock.client.writeScene(7, configuration), true);

  const modeWrite = mock.calls.findIndex((call) => call.method === 'PUT' && call.body.ModeNew7 === 2 && call.body.SceneNumberOfStates7 === 1);
  const createState = mock.calls.findIndex((call) => call.endpoint.endsWith('/createNewSceneState'));
  const countWrite = mock.calls.findIndex((call) => call.method === 'PUT' && call.body.SceneNumberOfStates7 === 2);
  assert.ok(modeWrite >= 0 && modeWrite < createState && createState < countWrite);
  assert.equal(mock.footswitch.ModeNew7, 2);
  assert.equal(mock.footswitch.SceneNumberOfStates7, 2);
  assert.equal(mock.footswitch.UserFootSwitchText7, 'C/C#');
});

test('scene writer waits for Prime to report a newly created second state', async () => {
  const mock = mockPrime({ createStateAfterReads: 2 });
  mock.footswitch.ModeNew4 = 2;
  mock.footswitch.SceneNumberOfStates4 = 1;
  const snapshot = await mock.client.readScenes();
  const configuration = { ...snapshot.switches[4], mode: 2, numberOfStates: 2, userLabel: 'G#/A' };

  const result = await mock.client.writeScene(4, configuration);

  assert.equal(result, true);
  assert.equal(mock.footswitch.SceneNumberOfStates4, 2);
  assert.ok(mock.calls.some((call) => call.method === 'PUT' && call.body.State2MacroColour4 !== undefined));
});

test('scene writer stops before writing when Prime never reports the new second state', async () => {
  const mock = mockPrime({ createStateAfterReads: -1 });
  mock.footswitch.ModeNew4 = 2;
  mock.footswitch.SceneNumberOfStates4 = 1;
  const snapshot = await mock.client.readScenes();
  const configuration = { ...snapshot.switches[4], mode: 2, numberOfStates: 2, userLabel: 'G#/A' };

  await assert.rejects(mock.client.writeScene(4, configuration), /original switch 4 assignment was restored/);

  assert.equal(mock.footswitch.ModeNew4, 2);
  assert.equal(mock.footswitch.SceneNumberOfStates4, 1);
  assert.equal(mock.footswitch.UserFootSwitchText4, 'Old 4');
});

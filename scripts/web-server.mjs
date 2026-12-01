import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackupStore } from '../web/backup-store.mjs';
import {
  buildOverwrite,
  changedSceneSwitches,
  detectEffectSwitchTargets,
  detectPitchSlots,
  equalSceneSwitch,
  equalSceneSnapshot,
  normalizeHost,
  PrimeRemoteClient,
  sceneSnapshotMismatch,
  stableStringify,
} from '../web/prime-api.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(root, 'web');
const host = process.env.PRIME_CONTROLLER_HOST || '127.0.0.1';
const port = Number(process.env.PRIME_CONTROLLER_PORT || 8765);
const store = new BackupStore(process.env.PRIME_CONTROLLER_DB || undefined);
const clients = new Map();
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function readBody(request) {
  let length = 0;
  const parts = [];
  for await (const part of request) {
    length += part.length;
    if (length > 1024 * 1024) throw new Error('Request body exceeds 1 MiB');
    parts.push(part);
  }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
}

function clientFor(value) {
  const safeHost = normalizeHost(value);
  let client = clients.get(safeHost);
  if (!client) {
    client = new PrimeRemoteClient(safeHost);
    clients.set(safeHost, client);
  }
  return client;
}

function mergedSnapshot(base, replacements) {
  return { ...base, switches: { ...base.switches, ...replacements } };
}

function expectedAtProgress(operation, progress) {
  const switches = {};
  for (const scene of progress) switches[scene] = operation.after.switches[scene];
  return mergedSnapshot(operation.before, switches);
}

async function readStableSceneSnapshot(client, rigId, expected = null) {
  let previous = null;
  let latest = null;
  let matchingReads = 0;
  let lastError = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    if (await client.currentRigId() !== rigId) throw new Error('Active rig changed while scene readback was stabilizing');
    try {
      latest = await client.readScenes();
      if (latest?.rigId === rigId) {
        const matches = expected ? equalSceneSnapshot(latest, expected) : previous && equalSceneSnapshot(latest, previous);
        matchingReads = matches ? matchingReads + 1 : expected ? 0 : 1;
        if (matchingReads >= 2) return latest;
        previous = latest;
      } else {
        previous = null;
        matchingReads = 0;
      }
    } catch (error) {
      latest = null;
      previous = null;
      matchingReads = 0;
      lastError = error;
    }
    if (attempt < 11) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (expected && latest) throw new Error(`Scene readback did not stabilize: ${sceneSnapshotMismatch(expected, latest)}`);
  throw new Error(`Prime scene readback did not stabilize${lastError ? `: ${lastError.message}` : ''}`);
}

async function prepareOverwrite(body) {
  const client = clientFor(body.host);
  const connection = await client.connect();
  const [before, effects] = await Promise.all([readStableSceneSnapshot(client, connection.rigId), client.readEffects()]);
  if (!before || before.rigId !== connection.rigId || Object.keys(before.switches).length !== 8) {
    throw new Error('A complete, stable eight-switch snapshot could not be read');
  }
  if (effects.rigId !== before.rigId) throw new Error('The active rig changed while effect and switch state were read');
  const pitchSlots = detectPitchSlots(before, effects);
  const effectTargets = detectEffectSwitchTargets(effects);
  const after = buildOverwrite(before, body.playingRoot, effectTargets);
  const backup = store.createBackup(before);
  const reopened = store.getBackup(backup.id);
  if (!reopened || stableStringify(reopened.snapshot) !== stableStringify(before)) {
    throw new Error(`Backup ${backup.id} did not reopen exactly; no rig writes were attempted`);
  }
  if (await client.currentRigId() !== before.rigId || !equalSceneSnapshot(await readStableSceneSnapshot(client, before.rigId), before)) {
    throw new Error(`Rig changed while the backup was prepared; backup ${backup.id} was retained`);
  }
  const existingOperation = store.listPendingOperations()
    .filter((operation) => operation.kind === 'overwrite' && operation.status === 'prepared' && operation.rigId === before.rigId)
    .map((operation) => store.getOperation(operation.id))
    .find((operation) => operation && equalSceneSnapshot(operation.before, before) && equalSceneSnapshot(operation.after, after));
  const operationId = existingOperation?.id ?? store.createOperation({
    backupId: backup.id,
    kind: 'overwrite',
    rigId: before.rigId,
    firmware: before.firmware,
    before,
    after,
  });
  const tunerSummary = (state) => [
    state.blocks.find((block) => block.slot === pitchSlots.dropTuneSlot),
    state.blocks.find((block) => block.slot === pitchSlots.upTuneSlot),
  ].map((block) => `${block.blockId}/${block.presetId ?? '—'}/${block.mode === 1 ? 'ON' : block.mode === 2 ? 'OFF' : 'No Change'}`).join(' · ');
  const switchesToWrite = changedSceneSwitches(before, after);
  return {
    operationId,
    backupId: backup.id,
    rig: { name: before.rigName, id: before.rigId, firmware: before.firmware },
    pitchSlots,
    effectTargets,
    playingRoot: body.playingRoot,
    changes: switchesToWrite.map((scene) => {
      if (scene === 4 || scene === 8) {
        const effect = scene === 4 ? effectTargets.acousticSim : effectTargets.firstDistortion;
        return { scene, label: effect.name, assignment: `${effect.name} · latch on/off` };
      }
      return {
        scene,
        label: after.switches[scene].userLabel,
        stateA: tunerSummary(after.switches[scene].a),
        stateB: tunerSummary(after.switches[scene].b),
      };
    }),
    switchNumbers: switchesToWrite,
    preservedSwitches: Array.from({ length: 8 }, (_, index) => index + 1).filter((number) => !switchesToWrite.includes(number)),
    message: `Backup ${backup.reused ? 'reused because the rig snapshot is identical' : 'created and reopened'}; the preview matches the active rig. No switch writes have happened.`,
  };
}

async function prepareRestore(body) {
  const backup = store.getBackup(body.backupId);
  if (!backup) throw new Error('The selected backup could not be reopened');
  const client = clientFor(body.host);
  const connection = await client.connect();
  if (connection.rigId !== backup.rigId) throw new Error('Restore is limited to the matching rig');
  if (connection.firmware !== backup.firmware) throw new Error('Firmware differs from the saved backup; refusing restore');
  const before = await readStableSceneSnapshot(client, connection.rigId);
  if (!before || before.rigId !== backup.rigId || Object.keys(before.switches).length !== 8) {
    throw new Error('Restore requires a complete eight-switch snapshot from the matching rig');
  }
  const after = mergedSnapshot(backup.snapshot, {});
  const existingOperation = store.listPendingOperations()
    .filter((operation) => operation.kind === 'restore' && operation.status === 'prepared' && operation.backupId === backup.id && operation.rigId === before.rigId)
    .map((operation) => store.getOperation(operation.id))
    .find((operation) => operation && equalSceneSnapshot(operation.before, before) && equalSceneSnapshot(operation.after, after));
  const operationId = existingOperation?.id ?? store.createOperation({
    backupId: backup.id,
    kind: 'restore',
    rigId: before.rigId,
    firmware: before.firmware,
    before,
    after,
  });
  return {
    operationId,
    backupId: backup.id,
    rig: { name: before.rigName, id: before.rigId, firmware: before.firmware },
    changes: changedSceneSwitches(before, after).map((scene) => ({ scene, label: after.switches[scene].userLabel })),
    switchNumbers: changedSceneSwitches(before, after),
    reusedOperation: Boolean(existingOperation),
    preservedSwitches: changedSceneSwitches(before, after).length
      ? Array.from({ length: 8 }, (_, index) => index + 1).filter((number) => !changedSceneSwitches(before, after).includes(number))
      : Array.from({ length: 8 }, (_, index) => index + 1),
    message: `Restore preview is current${existingOperation ? ' and reuses the existing matching operation' : ''}. Only the assignments that differ from this backup will be written.`,
  };
}

async function applyOperation(body) {
  const operation = store.getOperation(body.operationId);
  if (!operation) throw new Error('Reviewed operation was not found');
  if (body.confirm !== operation.id) throw new Error('Confirmation did not match this reviewed operation');
  if (!['prepared', 'applying', 'partial', 'interrupted'].includes(operation.status)) throw new Error(`This operation is ${operation.status} and cannot be resumed`);
  const backup = store.getBackup(operation.backupId);
  if (!backup || backup.rigId !== operation.rigId || backup.firmware !== operation.firmware) {
    throw new Error('The durable backup is missing or does not match this operation');
  }
  const client = clientFor(body.host);
  if (await client.currentRigId() !== operation.rigId) throw new Error('Active rig does not match the reviewed operation');

  const changed = changedSceneSwitches(operation.before, operation.after);
  let progress = [];
  let verified = [];
  const actualBeforeResume = await readStableSceneSnapshot(client, operation.rigId);
  for (const scene of changed) {
    const observed = actualBeforeResume?.switches[scene];
    if (equalSceneSwitch(observed, operation.after.switches[scene])) {
      progress.push(scene);
      verified.push(scene);
    } else if (!equalSceneSwitch(observed, operation.before.switches[scene])) {
      const mismatch = sceneSnapshotMismatch({ ...operation.before, switches: { ...operation.before.switches, [scene]: operation.before.switches[scene] } }, actualBeforeResume);
      store.updateOperation(operation.id, { status: 'partial', progress: operation.progress, verified: operation.verified, error: `Switch ${scene} is neither the reviewed before nor after state; ${mismatch}` });
      throw new Error(`Switch ${scene} is in an unreviewed state; no further writes were attempted. Restore from backup ${operation.backupId} or prepare a new preview.`);
    }
  }
  const expectedBefore = expectedAtProgress(operation, progress);
  if (!equalSceneSnapshot(actualBeforeResume, expectedBefore)) {
    const mismatch = sceneSnapshotMismatch(expectedBefore, actualBeforeResume);
    store.updateOperation(operation.id, { status: progress.length ? 'partial' : 'stale', progress, verified, error: `Rig changed after preview; ${mismatch}` });
    throw new Error(`Rig changed after preview; ${mismatch}. No further writes were attempted. Backup ${operation.backupId} is retained.`);
  }

  store.updateOperation(operation.id, { status: 'applying', progress, verified });
  for (const scene of changed) {
    if (progress.includes(scene)) continue;
    const expected = expectedAtProgress(operation, progress);
    const actualBeforeWrite = await readStableSceneSnapshot(client, operation.rigId);
    if (await client.currentRigId() !== operation.rigId || !equalSceneSnapshot(actualBeforeWrite, expected)) {
      const mismatch = sceneSnapshotMismatch(expected, actualBeforeWrite);
      store.updateOperation(operation.id, { status: 'partial', progress, verified, error: `Rig changed at switch ${scene}; ${mismatch}` });
      throw new Error(`Rig changed at switch ${scene}; ${mismatch}. Stopped. Backup ${operation.backupId} is retained.`);
    }
    try {
      if (!(await client.writeScene(scene, operation.after.switches[scene]))) throw new Error('Prime rejected the scene write');
      const expectedAfter = expectedAtProgress(operation, [...progress, scene]);
      const actual = await readStableSceneSnapshot(client, operation.rigId, expectedAfter);
      if (!equalSceneSnapshot(actual, expectedAfter)) throw new Error(`Scene readback differed from the reviewed change: ${sceneSnapshotMismatch(expectedAfter, actual)}`);
      progress.push(scene);
      verified.push(scene);
      store.updateOperation(operation.id, { status: 'applying', progress, verified });
    } catch (error) {
      store.updateOperation(operation.id, { status: 'partial', progress, verified, error: `Stopped at switch ${scene}: ${error.message}` });
      throw new Error(`Stopped at switch ${scene}: ${error.message}. Backup ${operation.backupId} is retained.`);
    }
  }

  if (changed.length && (await client.currentRigId() !== operation.rigId || !(await client.saveRig()))) {
    store.updateOperation(operation.id, { status: 'partial', progress, verified, error: 'Rig save failed; backup retained' });
    throw new Error(`Rig save failed; backup ${operation.backupId} is retained.`);
  }
  const readback = await readStableSceneSnapshot(client, operation.rigId, operation.after);
  if (!equalSceneSnapshot(readback, operation.after)) {
    const mismatch = sceneSnapshotMismatch(operation.after, readback);
    store.updateOperation(operation.id, { status: 'partial', progress, verified, error: `Saved readback differed; ${mismatch}` });
    throw new Error(`Saved readback differed from preview: ${mismatch}. Backup ${operation.backupId} is retained.`);
  }
  const result = store.updateOperation(operation.id, { status: operation.kind === 'restore' ? 'restored' : 'applied', progress, verified });
  return {
    operation: result,
    message: `${operation.kind === 'restore' ? 'Backup restored' : 'Reviewed assignments applied'} and read back on ${changed.length ? `switches ${changed.join(', ')}` : 'all switches (already matched)'}${operation.kind === 'restore' ? '' : '; pitch is on 1, 2, 3, 5, 6, 7, Acoust Sim is on 4, and the first distortion is on 8'}.`,
  };
}

async function handleApi(request, response, url) {
  try {
    if (request.method === 'GET' && url.pathname === '/api/health') {
      return json(response, 200, { ok: true, app: 'HeadRush Prime Controller Web' });
    }
    if (request.method === 'GET' && url.pathname === '/api/backups') {
      return json(response, 200, { backups: store.listBackups(), pending: store.listPendingOperations() });
    }
    if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
    const body = await readBody(request);
    if (url.pathname === '/api/prime/connect') {
      return json(response, 200, await clientFor(body.host).connect());
    }
    if (url.pathname === '/api/prime/state') {
      const client = clientFor(body.host);
      const connection = await client.connect();
      return json(response, 200, { ...connection, lastScene: await client.lastScenePosition() });
    }
    if (url.pathname === '/api/prime/effects') {
      return json(response, 200, await clientFor(body.host).readEffects());
    }
    if (url.pathname === '/api/prime/effects/set') {
      const client = clientFor(body.host);
      return json(response, 200, await client.setEffectState(Number(body.slot), body.state, body.rigId));
    }
    if (url.pathname === '/api/prime/scenes') {
      return json(response, 200, await clientFor(body.host).readScenes());
    }
    if (url.pathname === '/api/prime/scene/activate') {
      const client = clientFor(body.host);
      return json(response, 200, await client.activateSceneState(Number(body.switchNumber), body.side, body.rigId || body.expectedRigId));
    }
    if (url.pathname === '/api/prime/footswitch/press') {
      const client = clientFor(body.host);
      return json(response, 200, await client.pressFootswitch(Number(body.switchNumber), body.rigId));
    }
    if (url.pathname === '/api/backups/delete') {
      if (!body.backupId || body.confirm !== body.backupId) throw new Error('Backup deletion confirmation did not match');
      const result = store.deleteBackup(body.backupId);
      if (!result.deleted) throw new Error(result.reason);
      return json(response, 200, result);
    }
    if (url.pathname === '/api/overwrite/prepare') {
      return json(response, 200, await prepareOverwrite(body));
    }
    if (url.pathname === '/api/restore/prepare') {
      return json(response, 200, await prepareRestore(body));
    }
    if (url.pathname === '/api/operations/apply') {
      return json(response, 200, await applyOperation(body));
    }
    return json(response, 404, { error: 'Unknown API path' });
  } catch (error) {
    return json(response, error.status === 401 || error.status === 403 ? error.status : 400, {
      error: error.message || 'Request failed',
    });
  }
}

async function handleStatic(response, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  } catch {
    response.writeHead(400).end('Invalid path');
    return;
  }
  const filename = path.resolve(webRoot, `.${pathname}`);
  if (filename !== webRoot && !filename.startsWith(`${webRoot}${path.sep}`)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const contents = await readFile(filename);
    response.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(filename)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(contents);
  } catch {
    response.writeHead(404).end('Not found');
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url, `http://${host}:${port}`);
  if (url.pathname.startsWith('/api/')) void handleApi(request, response, url);
  else void handleStatic(response, url);
});

server.listen(port, host, () => {
  console.log(`HeadRush Prime Controller Web is ready at http://${host}:${port}`);
  console.log('Prime control uses the local Remote API over Wi-Fi; scene writes require a reviewed preview and explicit confirmation.');
});

function shutdown() {
  server.close(() => {
    store.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

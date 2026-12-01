import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackupStore } from '../web/backup-store.mjs';
import { buildOverwrite, detectPitchSlots, normalizeHost, PrimeRemoteClient, stableStringify } from '../web/prime-api.mjs';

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

async function prepareOverwrite(body) {
  const client = clientFor(body.host);
  const connection = await client.connect();
  const before = await client.readScenes();
  if (!before || before.rigId !== connection.rigId || Object.keys(before.switches).length !== 8) {
    throw new Error('A complete, stable eight-switch snapshot could not be read');
  }
  const pitchSlots = detectPitchSlots(before);
  const after = buildOverwrite(before, body.playingRoot);
  const backup = store.createBackup(before);
  const reopened = store.getBackup(backup.id);
  if (!reopened || stableStringify(reopened.snapshot) !== stableStringify(before)) {
    throw new Error(`Backup ${backup.id} did not reopen exactly; no rig writes were attempted`);
  }
  if (await client.currentRigId() !== before.rigId || stableStringify(await client.readScenes()) !== stableStringify(before)) {
    throw new Error(`Rig changed while the backup was prepared; backup ${backup.id} was retained`);
  }
  const operationId = store.createOperation({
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
  return {
    operationId,
    backupId: backup.id,
    rig: { name: before.rigName, id: before.rigId, firmware: before.firmware },
    pitchSlots,
    playingRoot: body.playingRoot,
    changes: Array.from({ length: 6 }, (_, index) => {
      const scene = index + 1;
      return {
        scene,
        label: after.switches[scene].userLabel,
        stateA: tunerSummary(after.switches[scene].a),
        stateB: tunerSummary(after.switches[scene].b),
      };
    }),
    preservedSwitches: [7, 8],
    message: 'Backup reopened and the preview still matches the active rig. No scene writes have happened.',
  };
}

async function prepareRestore(body) {
  const backup = store.getBackup(body.backupId);
  if (!backup) throw new Error('The selected backup could not be reopened');
  const client = clientFor(body.host);
  const connection = await client.connect();
  if (connection.rigId !== backup.rigId) throw new Error('Restore is limited to the matching rig');
  if (connection.firmware !== backup.firmware) throw new Error('Firmware differs from the saved backup; refusing restore');
  const before = await client.readScenes();
  if (!before || before.rigId !== backup.rigId || Object.keys(before.switches).length !== 8) {
    throw new Error('Restore requires a complete eight-switch snapshot from the matching rig');
  }
  const after = mergedSnapshot(backup.snapshot, { 7: before.switches[7], 8: before.switches[8] });
  const operationId = store.createOperation({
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
    changes: Array.from({ length: 6 }, (_, index) => ({ scene: index + 1, label: after.switches[index + 1].userLabel })),
    preservedSwitches: [7, 8],
    message: 'Restore preview is current. Only switches 1–6 will be written; current 7–8 will be preserved.',
  };
}

async function applyOperation(body) {
  const operation = store.getOperation(body.operationId);
  if (!operation) throw new Error('Reviewed operation was not found');
  if (body.confirm !== operation.id) throw new Error('Confirmation did not match this reviewed operation');
  if (!['prepared', 'applying'].includes(operation.status)) throw new Error(`This operation is ${operation.status} and cannot be applied again`);
  const backup = store.getBackup(operation.backupId);
  if (!backup || backup.rigId !== operation.rigId || backup.firmware !== operation.firmware) {
    throw new Error('The durable backup is missing or does not match this operation');
  }
  const client = clientFor(body.host);
  if (await client.currentRigId() !== operation.rigId) throw new Error('Active rig does not match the reviewed operation');

  const expectedBefore = expectedAtProgress(operation, operation.progress);
  if (stableStringify(await client.readScenes()) !== stableStringify(expectedBefore)) {
    store.updateOperation(operation.id, { status: 'stale', progress: operation.progress, verified: operation.verified, error: 'Rig changed after preview; backup retained' });
    throw new Error(`Rig changed after preview; no further writes were attempted. Backup ${operation.backupId} is retained.`);
  }

  let progress = [...operation.progress];
  let verified = [...operation.verified];
  store.updateOperation(operation.id, { status: 'applying', progress, verified });
  for (let scene = 1; scene <= 6; scene++) {
    if (progress.includes(scene)) continue;
    const expected = expectedAtProgress(operation, progress);
    if (await client.currentRigId() !== operation.rigId || stableStringify(await client.readScenes()) !== stableStringify(expected)) {
      store.updateOperation(operation.id, { status: 'partial', progress, verified, error: `Rig changed at switch ${scene}; backup retained` });
      throw new Error(`Rig changed at switch ${scene}; stopped. Backup ${operation.backupId} is retained.`);
    }
    try {
      if (!(await client.writeScene(scene, operation.after.switches[scene]))) throw new Error('Prime rejected the scene write');
      const actual = await client.readScenes();
      const expectedAfter = expectedAtProgress(operation, [...progress, scene]);
      if (stableStringify(actual) !== stableStringify(expectedAfter)) throw new Error('Scene readback differed from the reviewed change');
      progress.push(scene);
      verified.push(scene);
      store.updateOperation(operation.id, { status: 'applying', progress, verified });
    } catch (error) {
      store.updateOperation(operation.id, { status: 'partial', progress, verified, error: `Stopped at switch ${scene}: ${error.message}` });
      throw new Error(`Stopped at switch ${scene}: ${error.message}. Backup ${operation.backupId} is retained.`);
    }
  }

  if (await client.currentRigId() !== operation.rigId || !(await client.saveRig())) {
    store.updateOperation(operation.id, { status: 'partial', progress, verified, error: 'Rig save failed; backup retained' });
    throw new Error(`Rig save failed; backup ${operation.backupId} is retained.`);
  }
  const readback = await client.readScenes();
  if (stableStringify(readback) !== stableStringify(operation.after)) {
    store.updateOperation(operation.id, { status: 'partial', progress, verified, error: 'Saved readback differed; backup retained' });
    throw new Error(`Saved readback differed from preview; backup ${operation.backupId} is retained.`);
  }
  const result = store.updateOperation(operation.id, { status: operation.kind === 'restore' ? 'restored' : 'applied', progress, verified });
  return { operation: result, message: operation.kind === 'restore' ? 'Original states 1–6 restored and verified; current 7–8 preserved.' : 'Switches 1–6 saved and read back; switches 7–8 are unchanged.' };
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
    if (url.pathname === '/api/prime/scenes') {
      return json(response, 200, await clientFor(body.host).readScenes());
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
  console.log('MIDI output requires a browser with Web MIDI support; scene operations require explicit confirmation in the UI.');
});

function shutdown() {
  server.close(() => {
    store.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

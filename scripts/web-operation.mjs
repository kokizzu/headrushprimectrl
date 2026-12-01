import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { isPrimeHostUnreachable, normalizeHost, primeHostCandidates } from '../web/prime-api.mjs';

const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);
const base = new URL(process.env.PRIME_CONTROLLER_URL || 'http://127.0.0.1:8765/');
const reviewedOperationFile = path.join(os.tmpdir(), 'headrushprimectrl-web-reviewed-operation.id');
const reviewedRestoreFile = path.join(os.tmpdir(), 'headrushprimectrl-web-reviewed-restore.id');
if (base.protocol !== 'http:' || !loopbackHosts.has(base.hostname)) {
  throw new Error('PRIME_CONTROLLER_URL must point to the local loopback bridge');
}

async function post(path, body) {
  const response = await fetch(new URL(path, base), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Bridge returned HTTP ${response.status} without a JSON response`);
  }
  if (!response.ok) throw new Error(result.error || `Bridge returned HTTP ${response.status}`);
  return result;
}

async function get(path) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(15_000) });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Bridge returned HTTP ${response.status} without a JSON response`);
  }
  if (!response.ok) throw new Error(result.error || `Bridge returned HTTP ${response.status}`);
  return result;
}

async function connectToPrimeHost() {
  const explicitHost = process.env.PRIME_HOST;
  const requestedHost = normalizeHost(explicitHost || 'headrushprime.local');
  const candidates = explicitHost ? [requestedHost] : primeHostCandidates(requestedHost, process.env.PRIME_FALLBACK_HOST);
  let lastError;
  for (const candidate of candidates) {
    try {
      await post('/api/prime/connect', { host: candidate });
      return candidate;
    } catch (error) {
      lastError = error;
      if (candidate === candidates.at(-1) || !isPrimeHostUnreachable(error)) throw error;
      console.log(`Prime host ${candidate} was unreachable; trying ${candidates[candidates.indexOf(candidate) + 1]}`);
    }
  }
  throw lastError || new Error('Prime connection failed');
}

const [mode, argument] = process.argv.slice(2);
if (mode === 'preview') {
  const host = await connectToPrimeHost();
  const playingRoot = process.env.PRIME_PLAYING_ROOT || argument || 'G';
  const result = await post('/api/overwrite/prepare', {
    host,
    playingRoot,
  });
  const temporary = `${reviewedOperationFile}.tmp`;
  await writeFile(temporary, `${result.operationId}\n`, { mode: 0o600 });
  await rename(temporary, reviewedOperationFile);
  console.log(JSON.stringify(result, null, 2));
  console.log(`Apply only after reviewing this preview: make web-operation-apply`);
} else if (mode === 'apply') {
  const host = await connectToPrimeHost();
  const operationId = (await readFile(reviewedOperationFile, 'utf8')).trim();
  if (!/^[A-Za-z0-9-]{1,80}$/.test(operationId || '')) {
    throw new Error('The reviewed operation id is invalid; run make web-overwrite-preview again');
  }
  const result = await post('/api/operations/apply', {
    host,
    operationId,
    confirm: operationId,
  });
  console.log(JSON.stringify(result, null, 2));
  await unlink(reviewedOperationFile).catch(() => {});
} else if (mode === 'list') {
  console.log(JSON.stringify(await get('/api/backups'), null, 2));
} else if (mode === 'restore-preview') {
  let backupId = argument;
  if (!backupId) {
    const { backups = [] } = await get('/api/backups');
    console.log('Available scene backups:');
    for (const backup of backups) console.log(`${backup.id} · ${backup.rigName} · ${backup.firmware} · ${backup.createdAt}`);
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    backupId = (await terminal.question('Backup ID to preview for restore: ')).trim();
    terminal.close();
  }
  if (!/^[A-Za-z0-9-]{1,80}$/.test(backupId || '')) throw new Error('usage: make web-restore-preview BACKUP_ID=<reviewed backup id>');
  const host = await connectToPrimeHost();
  const result = await post('/api/restore/prepare', {
    host,
    backupId,
  });
  const temporary = `${reviewedRestoreFile}.tmp`;
  await writeFile(temporary, `${result.operationId}\n`, { mode: 0o600 });
  await rename(temporary, reviewedRestoreFile);
  console.log(JSON.stringify(result, null, 2));
  console.log('Apply only after reviewing this restore preview: make web-restore-apply');
} else if (mode === 'restore-apply') {
  const host = await connectToPrimeHost();
  const operationId = (await readFile(reviewedRestoreFile, 'utf8')).trim();
  if (!/^[A-Za-z0-9-]{1,80}$/.test(operationId || '')) {
    throw new Error('The reviewed restore operation id is invalid; run make web-restore-preview BACKUP_ID=<id> again');
  }
  const result = await post('/api/operations/apply', {
    host,
    operationId,
    confirm: operationId,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.operation?.status === 'restored') await unlink(reviewedRestoreFile).catch(() => {});
} else {
  throw new Error('usage: make web-backup-list | make web-overwrite-preview | make web-operation-apply | make web-restore-preview BACKUP_ID=<id> | make web-restore-apply');
}

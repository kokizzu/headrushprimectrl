import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);
const base = new URL(process.env.PRIME_CONTROLLER_URL || 'http://127.0.0.1:8765/');
const reviewedOperationFile = path.join(os.tmpdir(), 'headrushprimectrl-web-reviewed-operation.id');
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

const [mode] = process.argv.slice(2);
if (mode === 'preview') {
  const result = await post('/api/overwrite/prepare', {
    host: process.env.PRIME_HOST || 'headrushprime.local',
    playingRoot: process.env.PRIME_PLAYING_ROOT || 'G',
  });
  const temporary = `${reviewedOperationFile}.tmp`;
  await writeFile(temporary, `${result.operationId}\n`, { mode: 0o600 });
  await rename(temporary, reviewedOperationFile);
  console.log(JSON.stringify(result, null, 2));
  console.log(`Apply only after reviewing this preview: make web-operation-apply`);
} else if (mode === 'apply') {
  const operationId = (await readFile(reviewedOperationFile, 'utf8')).trim();
  if (!/^[A-Za-z0-9-]{1,80}$/.test(operationId || '')) {
    throw new Error('The reviewed operation id is invalid; run make web-overwrite-preview again');
  }
  const result = await post('/api/operations/apply', {
    host: process.env.PRIME_HOST || 'headrushprime.local',
    operationId,
    confirm: operationId,
  });
  console.log(JSON.stringify(result, null, 2));
  await unlink(reviewedOperationFile).catch(() => {});
} else {
  throw new Error('usage: make web-overwrite-preview | make web-operation-apply');
}

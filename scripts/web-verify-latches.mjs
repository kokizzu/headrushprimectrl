import { isFullSizePrimeName, isPrimeHostUnreachable, normalizeHost, primeHostCandidates } from '../web/prime-api.mjs';

const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);
const bridge = new URL(process.env.PRIME_CONTROLLER_URL || 'http://127.0.0.1:8765/');
if (bridge.protocol !== 'http:' || !loopbackHosts.has(bridge.hostname)) {
  throw new Error('PRIME_CONTROLLER_URL must point to the local loopback bridge');
}
const explicitHost = process.env.PRIME_HOST;
const requestedHost = normalizeHost(explicitHost || 'headrushprime.local');
const targets = [
  { number: 5, name: 'Acoust Sim' },
  { number: 6, name: 'D1 Dist' },
];

async function post(path, body = {}) {
  const response = await fetch(new URL(path, bridge), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Bridge returned HTTP ${response.status} without JSON`);
  }
  if (!response.ok) throw new Error(result.error || `Bridge returned HTTP ${response.status}`);
  return result;
}

async function connectPrime() {
  const candidates = explicitHost ? [requestedHost] : primeHostCandidates(requestedHost, process.env.PRIME_FALLBACK_HOST);
  let lastError;
  for (const candidate of candidates) {
    try {
      return { host: candidate, connection: await post('/api/prime/connect', { host: candidate }) };
    } catch (error) {
      lastError = error;
      if (candidate === candidates.at(-1) || !isPrimeHostUnreachable(error)) throw error;
      console.log(`Prime host ${candidate} was unreachable; trying ${candidates[candidates.indexOf(candidate) + 1]}`);
    }
  }
  throw lastError || new Error('Prime connection failed');
}

function findSlot(snapshot, expected) {
  const slot = snapshot.slots?.find((item) => item.number === expected.number);
  if (!slot || slot.name !== expected.name || slot.evidence !== 'CONFIRMED' || !['ON', 'OFF'].includes(slot.state)) {
    throw new Error(`Effect slot ${expected.number} must be confirmed as ${expected.name}; read ${JSON.stringify(slot ?? null)}`);
  }
  return slot;
}

const { host, connection } = await connectPrime();
if (!isFullSizePrimeName(connection.deviceName)) throw new Error(`Expected a full-size HeadRush Prime, received ${connection.deviceName}`);
if (!connection.rigId) throw new Error('Prime did not report an active rig ID');

const readEffects = async () => {
  const snapshot = await post('/api/prime/effects', { host });
  if (snapshot.rigId !== connection.rigId) throw new Error('Active rig changed during the effect-latch check');
  return snapshot;
};
const initial = await readEffects();
const original = targets.map((target) => ({ ...target, state: findSlot(initial, target).state }));
const tested = [];
let testFailure = null;

try {
  for (const target of original) {
    const desired = target.state === 'ON' ? 'OFF' : 'ON';
    const result = await post('/api/prime/effects/set', { host, slot: target.number, state: desired, rigId: connection.rigId });
    if (result.snapshot?.rigId !== connection.rigId || result.slot?.state !== desired) {
      throw new Error(`Prime did not confirm slot ${target.number} ${desired} in the command response`);
    }
    const readback = findSlot(await readEffects(), target);
    if (readback.state !== desired) throw new Error(`Prime read back slot ${target.number} as ${readback.state}, expected ${desired}`);
    tested.push({ number: target.number, name: target.name, before: target.state, toggled: desired, confirmed: true });
  }
} catch (error) {
  testFailure = error;
}

const restorationErrors = [];
const restored = [];
for (const target of original) {
  try {
    const current = findSlot(await readEffects(), target);
    if (current.state !== target.state) {
      await post('/api/prime/effects/set', { host, slot: target.number, state: target.state, rigId: connection.rigId });
    }
    const readback = findSlot(await readEffects(), target);
    if (readback.state !== target.state) throw new Error(`Prime read back ${readback.state}; expected restored ${target.state}`);
    restored.push({ number: target.number, state: target.state, confirmed: true });
  } catch (error) {
    restorationErrors.push(`slot ${target.number} (${target.name}): ${error.message}`);
  }
}

if (restorationErrors.length) {
  throw new Error(`Effect latch verification did not restore the starting state: ${restorationErrors.join('; ')}${testFailure ? `; test error: ${testFailure.message}` : ''}`);
}
if (testFailure) throw testFailure;

console.log(JSON.stringify({
  device: connection.deviceName,
  firmware: connection.firmware,
  rig: connection.rigName,
  tested,
  restored,
}, null, 2));

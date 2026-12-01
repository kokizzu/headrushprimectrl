import { isFullSizePrimeName, isPrimeHostUnreachable, normalizeHost, primeHostCandidates } from '../web/prime-api.mjs';

const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);
const bridge = new URL(process.env.PRIME_CONTROLLER_URL || 'http://127.0.0.1:8765/');
if (bridge.protocol !== 'http:' || !loopbackHosts.has(bridge.hostname)) {
  throw new Error('PRIME_CONTROLLER_URL must point to the local loopback bridge');
}
const explicitHost = process.env.PRIME_HOST;
const requestedHost = normalizeHost(explicitHost || 'headrushprime.local');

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

function requirePitchBlock(scenes, scene, side, blockName, expectedMode, expectedPreset) {
  const blocks = scenes.switches[scene]?.[side.toLowerCase()]?.blocks ?? [];
  const block = blocks.find((item) => item.blockId.replaceAll('_', ' ').trim().toLowerCase() === blockName.toLowerCase());
  if (!block || block.mode !== expectedMode || (expectedPreset !== undefined && block.presetId !== expectedPreset)) {
    throw new Error(`Switch ${scene}${side} ${blockName} does not match the reviewed pitch assignment`);
  }
}

function requireEffectState(snapshot, slotNumber, expected) {
  const slot = snapshot.slots?.find((item) => item.number === slotNumber);
  if (!slot || slot.evidence !== 'CONFIRMED' || slot.state !== expected) {
    throw new Error(`Effect slot ${slotNumber} expected confirmed ${expected}; received ${slot?.state ?? 'unavailable'}`);
  }
  return { number: slot.number, name: slot.name, state: slot.state, evidence: slot.evidence };
}

const { host, connection } = await connectPrime();
if (!isFullSizePrimeName(connection.deviceName)) throw new Error(`Expected a full-size HeadRush Prime, received ${connection.deviceName}`);
if (!connection.rigId) throw new Error('Prime did not report an active rig ID');

const assignments = await post('/api/prime/scenes', { host });
requirePitchBlock(assignments, 3, 'B', 'Drop Tune', 2);
requirePitchBlock(assignments, 3, 'B', 'Up Tune', 2);
requirePitchBlock(assignments, 1, 'B', 'Drop Tune', 1, '+ Down 4');
requirePitchBlock(assignments, 1, 'B', 'Up Tune', 2);

const initialEffects = await post('/api/prime/effects', { host });
const neutral = await post('/api/prime/scene/activate', { host, switchNumber: 3, side: 'B', rigId: connection.rigId });
if (!neutral.confirmed) throw new Error(neutral.message || 'Neutral G scene activation was not confirmed');
const neutralEffects = await post('/api/prime/effects', { host });
const neutralReadback = [requireEffectState(neutralEffects, 2, 'OFF'), requireEffectState(neutralEffects, 3, 'OFF')];

const target = await post('/api/prime/scene/activate', { host, switchNumber: 1, side: 'B', rigId: connection.rigId });
if (!target.confirmed) throw new Error(target.message || 'D-sharp scene activation was not confirmed');
const targetEffects = await post('/api/prime/effects', { host });
const targetReadback = [requireEffectState(targetEffects, 2, 'ON'), requireEffectState(targetEffects, 3, 'OFF')];
const finalState = await post('/api/prime/state', { host });
if (finalState.rigId !== connection.rigId || finalState.lastScene?.scene !== 1 || finalState.lastScene?.side !== 'B') {
  throw new Error('Final Prime readback did not confirm switch 1B for D♯');
}

console.log(JSON.stringify({
  device: connection.deviceName,
  firmware: connection.firmware,
  rig: connection.rigName,
  sequence: [
    { target: 'G neutral', switch: '3B', confirmed: neutral.confirmed, pitchEffects: neutralReadback },
    { target: 'D#', switch: '1B', preset: '+ Down 4', confirmed: target.confirmed, pitchEffects: targetReadback },
  ],
  finalScene: `${finalState.lastScene.scene}${finalState.lastScene.side}`,
}, null, 2));

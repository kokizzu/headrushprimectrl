import { lookup } from 'node:dns/promises';
import { detectEffectSwitchTargets, normalizeHost, PITCH_SCENE_SWITCHES, PrimeRemoteClient } from '../web/prime-api.mjs';

const rawHost = process.argv[2] || process.env.PRIME_HOST || 'headrushprime.local';
let host;
try {
  host = normalizeHost(rawHost);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const client = new PrimeRemoteClient(host);
const metadataKeys = new Set(['SceneActive1', 'SceneState1', 'Module4', 'Operation4', 'ModeNew4']);

function findMetadata(value, path = '', output = {}) {
  if (!value || typeof value !== 'object') return output;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (metadataKeys.has(key)) output[key] = { path: childPath, value: child };
    findMetadata(child, childPath, output);
  }
  return output;
}

try {
  const addresses = await lookup(host, { all: true, verbatim: true });
  console.log(`Resolved Prime host: ${addresses.map(({ address }) => address).join(', ') || 'no addresses'}`);
  const connection = await client.connect();
  console.log(`Connected: ${connection.deviceName}`);
  console.log(`Firmware: ${connection.firmware || 'not reported'}`);
  console.log(`Active rig: ${connection.rigName} (${connection.rigId})`);
  const lastScene = await client.lastScenePosition();
  console.log(`Active scene feedback: ${lastScene ? `${lastScene.scene}${lastScene.side}` : 'unavailable'}`);

  const effects = await client.readEffects();
  console.log(`Effect sync: ${effects.slots.filter((slot) => slot.evidence === 'CONFIRMED').length}/14 confirmed`);
  for (const slot of effects.slots) {
    console.log(`${String(slot.number).padStart(2, '0')} · ${slot.name ?? 'unread'} · ${slot.state.toLowerCase()}`);
  }
  try {
    const targets = detectEffectSwitchTargets(effects);
    console.log(`Requested latch assignments: switch 4 → ${targets.acousticSim.name} (slot ${targets.acousticSim.slot}); switch 8 → ${targets.firstDistortion.name} (slot ${targets.firstDistortion.slot})`);
  } catch (error) {
    console.log(`Requested latch assignments unavailable: ${error.message}`);
  }

  const scenes = await client.readScenes();
  console.log(`Scene read: eight switches read for ${scenes.rigName}`);
  for (let number = 1; number <= 8; number++) {
    const footswitch = scenes.switches[number];
    console.log(`Switch ${number}: mode=${footswitch.mode} module=${JSON.stringify(footswitch.module)} operation=${JSON.stringify(footswitch.operation)} states=${footswitch.numberOfStates} selectedState=${footswitch.activeState} A colour=${footswitch.a.macroColour} B colour=${footswitch.b.macroColour} label=${JSON.stringify(footswitch.userLabel)}`);
  }
  console.log('Pitch preset readback:');
  for (const number of PITCH_SCENE_SWITCHES) {
    const footswitch = scenes.switches[number];
    for (const [side, state] of [['A', footswitch.a], ['B', footswitch.b]]) {
      const pitchBlocks = state.blocks
        .filter((block) => /^(?:Drop Tune|Up Tune)$/i.test(block.blockId.replaceAll('_', ' ').trim()))
        .map((block) => `${block.blockId} slot ${block.slot}: preset=${JSON.stringify(block.presetId)} mode=${block.mode}`);
      console.log(`Switch ${number}${side}: ${pitchBlocks.join('; ') || 'Drop Tune/Up Tune not found'}`);
    }
  }

  const raw = await client.properties('/Evil/Engine/FootSwitch');
  const assignmentReadback = Object.fromEntries(Object.entries(raw).filter(([key]) =>
    /^(?:LastScene|LastSceneState)$|^(?:SceneActive|SceneState|Module|Operation|ModeNew|SceneNumberOfStates|UserFootSwitchText)[1-8]$/.test(key),
  ));
  console.log(`Footswitch activation properties: ${JSON.stringify(assignmentReadback)}`);
  try {
    const meta = await client.request('/object-meta/Evil/Engine/FootSwitch');
    console.log(`Footswitch write metadata: ${JSON.stringify(findMetadata(meta))}`);
  } catch (error) {
    console.log(`Footswitch metadata unavailable: ${error.message}`);
  }
} catch (error) {
  console.error(`Prime connection failed at ${host}: ${error.message}`);
  process.exit(1);
}

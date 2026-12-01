import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isFullSizePrimeName, normalizeHost, stableStringify } from '../web/prime-api.mjs';

const sdkConfig = '/home/kyz/go/src/music_analyzer_obs_plugin/android/local.properties';
const sdkDir = readFileSync(sdkConfig, 'utf8').match(/^sdk\.dir=(.+)$/m)?.[1];
if (!sdkDir) throw new Error(`Android SDK path was not found in ${sdkConfig}`);
const adb = path.join(sdkDir, 'platform-tools/adb');
const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);
const bridge = new URL(process.env.PRIME_CONTROLLER_URL || 'http://127.0.0.1:8765/');
if (bridge.protocol !== 'http:' || !loopbackHosts.has(bridge.hostname)) {
  throw new Error('PRIME_CONTROLLER_URL must point to the local loopback bridge');
}
const host = normalizeHost(process.env.PRIME_HOST || '192.168.1.202');
const effectsToVerify = [
  { number: 5, name: 'Acoust Sim' },
  { number: 6, name: 'D1 Dist' },
];

function run(args, options = {}) {
  const result = spawnSync(adb, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
  return result.stdout;
}

const devices = run(['devices', '-l'])
  .split('\n').slice(1).map((line) => line.trim()).filter(Boolean)
  .map((line) => {
    const [serial, state, ...details] = line.split(/\s+/);
    return { serial, state, details: details.join(' ') };
  })
  .filter((device) => device.state === 'device');
if (devices.length !== 1 || !/itel/i.test(devices[0].details)) {
  throw new Error(`Expected one authorized itel; found ${devices.length ? devices.map((device) => device.details).join('; ') : 'none'}`);
}

const [device] = devices;
const serialArgs = ['-s', device.serial];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readInstalledBackup(backupId) {
  const encoded = run([...serialArgs, 'shell', 'run-as', 'dev.kokizzu.headrushprime', 'cat', `files/scene-backups/${backupId}.json`]);
  return JSON.parse(encoded);
}

function backupMatchesPrime(backup, scenes) {
  const saved = backup?.snapshot;
  if (!saved || saved.rigId !== scenes.rigId || saved.rigName !== scenes.rigName || saved.firmware !== scenes.firmware) return false;
  const savedSwitches = Object.fromEntries((saved.switches ?? []).map(({ scene, ...configuration }) => [String(scene), configuration]));
  const liveSwitches = Object.fromEntries(Object.entries(scenes.switches ?? {}).map(([scene, configuration]) => [String(scene), configuration]));
  return stableStringify(savedSwitches) === stableStringify(liveSwitches);
}

async function post(pathname, body = {}) {
  const response = await fetch(new URL(pathname, bridge), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Prime bridge returned HTTP ${response.status}`);
  return result;
}

async function readSlot(target, rigId) {
  const snapshot = await post('/api/prime/effects', { host });
  if (snapshot.rigId !== rigId) throw new Error('Active rig changed during Android effect-control verification');
  const slot = snapshot.slots?.find((item) => item.number === target.number);
  if (!slot || slot.name !== target.name || slot.evidence !== 'CONFIRMED' || !['ON', 'OFF'].includes(slot.state)) {
    throw new Error(`Prime did not confirm ${target.name} in slot ${target.number}: ${JSON.stringify(slot ?? null)}`);
  }
  return slot.state;
}

async function waitForSlot(target, rigId, desired) {
  let state = 'UNKNOWN';
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt) await wait(200);
    state = await readSlot(target, rigId);
    if (state === desired) return state;
  }
  throw new Error(`Prime read back slot ${target.number} as ${state}, expected ${desired}`);
}

function captureScreen() {
  const screenshot = run([...serialArgs, 'exec-out', 'screencap', '-p'], { encoding: null, maxBuffer: 16 * 1024 * 1024 });
  if (!Buffer.isBuffer(screenshot) || screenshot.length < 24) throw new Error('The itel did not return a valid screenshot');
  return { screenshot, width: screenshot.readUInt32BE(16), height: screenshot.readUInt32BE(20) };
}

function decodeXml(value) {
  return value.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

function parseNodes(xml) {
  return [...xml.matchAll(/<node\b([^>]*)>/g)].map((match) => {
    const attributes = Object.fromEntries([...match[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((item) => [item[1], decodeXml(item[2])]));
    const bounds = attributes.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
    return { ...attributes, bounds: bounds?.slice(1).map(Number) ?? null };
  });
}

async function dumpUi() {
  run([...serialArgs, 'shell', 'uiautomator', 'dump', '/sdcard/headrush-ui-window.xml']);
  const xml = run([...serialArgs, 'exec-out', 'cat', '/sdcard/headrush-ui-window.xml']);
  if (!xml.includes('<hierarchy')) throw new Error('Android did not return an accessibility hierarchy');
  return { xml, nodes: parseNodes(xml) };
}

function matchText(node, label) {
  return node.text === label || node['content-desc'] === label || node.text?.includes(label) || node['content-desc']?.includes(label);
}

async function waitForText(label, attempts = 8) {
  let current;
  for (let attempt = 0; attempt < attempts; attempt++) {
    current = await dumpUi();
    if (current.nodes.some((node) => matchText(node, label))) return current;
    await wait(500);
  }
  const visible = current?.nodes.map((node) => node.text || node['content-desc']).filter(Boolean).join(' | ');
  const failureScreenshot = path.join('/tmp', 'headrushprimectrl-android-ui-failure.png');
  writeFileSync(failureScreenshot, captureScreen().screenshot);
  throw new Error(`Android UI did not show '${label}'. Visible text: ${visible || 'none'}. XML: ${current?.xml ?? 'unavailable'}. Screenshot: ${failureScreenshot}`);
}

async function tapText(label) {
  const { nodes } = await waitForText(label);
  const node = nodes.find((item) => (item.text === label || item['content-desc'] === label) && item.bounds)
    ?? nodes.find((item) => matchText(item, label) && item.bounds);
  if (!node) throw new Error(`Android UI label '${label}' had no tappable bounds`);
  await tapNode(node);
}

async function tapNode(node) {
  if (!node?.bounds) throw new Error('Android UI node had no tappable bounds');
  const [left, top, right, bottom] = node.bounds;
  run([...serialArgs, 'shell', 'input', 'tap', String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))]);
  await wait(500);
}

async function tapPadByScene(sceneLabel) {
  const { nodes } = await waitForText(`switch ${sceneLabel}`);
  const node = nodes.find((item) => item.text?.includes(`switch ${sceneLabel}`) && item.bounds)
    ?? nodes.find((item) => item['content-desc']?.includes(`switch ${sceneLabel}`) && item.bounds);
  if (!node) throw new Error(`Android pad for switch ${sceneLabel} had no tappable accessibility bounds`);
  await tapNode(node);
}

run([...serialArgs, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
let { width, height } = captureScreen();
run([...serialArgs, 'shell', 'input', 'swipe', String(Math.floor(width / 2)), String(Math.floor(height * 0.9)), String(Math.floor(width / 2)), String(Math.floor(height * 0.15)), '350']);
await wait(500);
run([...serialArgs, 'shell', 'am', 'force-stop', 'dev.kokizzu.headrushprime']);
run([...serialArgs, 'shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity']);
await wait(2500);

let ui = await dumpUi();
await tapText('Device settings');
const settingsScreenshot = path.join('/tmp', 'headrushprimectrl-android-settings.png');
writeFileSync(settingsScreenshot, captureScreen().screenshot);
for (let attempt = 0; attempt < 4; attempt++) {
  ui = await dumpUi();
  if (ui.nodes.some((node) => matchText(node, 'Exit demo mode') || matchText(node, 'Enter demo mode'))) break;
  const scrollArea = ui.nodes.filter((node) => node.scrollable === 'true' && node.bounds)
    .sort((left, right) => ((right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1])) - ((left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1])))[0];
  const bounds = scrollArea?.bounds ?? [0, 0, width, height];
  const x = Math.floor((bounds[0] + bounds[2]) / 2);
  const yStart = Math.floor(bounds[1] + (bounds[3] - bounds[1]) * 0.82);
  const yEnd = Math.floor(bounds[1] + (bounds[3] - bounds[1]) * 0.35);
  run([...serialArgs, 'shell', 'input', 'swipe', String(x), String(yStart), String(x), String(yEnd), '250']);
  await wait(350);
}
ui = await dumpUi();
if (ui.nodes.some((node) => matchText(node, 'Exit demo mode'))) {
  await waitForText('Exit demo mode', 4);
  await tapText('Exit demo mode');
} else if (!ui.nodes.some((node) => matchText(node, 'Enter demo mode'))) {
  const visible = ui.nodes.map((node) => `${node.text || node['content-desc'] || node.class || '?'} ${node.bounds ? `[${node.bounds.join(',')}]` : ''}`).join(' | ');
  throw new Error(`Could not locate the demo-mode control. Visible nodes: ${visible}. Settings screenshot: ${settingsScreenshot}`);
}
await waitForText('Enter demo mode', 12);
await tapText('Done');
ui = await waitForText('Prime Remote connected', 12);

const labels = ui.nodes.map((node) => node.text || node['content-desc']).filter(Boolean);
if (labels.some((label) => label.includes('DEMO MODE')) || labels.some((label) => label === 'Exit demo mode')) {
  throw new Error('Android remained in demo mode after settings verification');
}
if (!labels.some((label) => label.includes('Prime Remote connected'))) throw new Error('The live Prime Remote connection is not visible on the Android screen');

const connection = await post('/api/prime/connect', { host });
if (!isFullSizePrimeName(connection.deviceName) || !connection.rigId) throw new Error('The local bridge did not confirm the full-size Prime and active rig');

await tapText('Device settings');
await tapText('Find MIDI');
run([...serialArgs, 'shell', 'input', 'keyevent', 'KEYCODE_BACK']);
await wait(250);
const refreshedSettings = captureScreen();
writeFileSync(path.join('/tmp', 'headrushprimectrl-android-midi-refresh.png'), refreshedSettings.screenshot);
run([...serialArgs, 'shell', 'input', 'tap', String(Math.floor(refreshedSettings.width * 0.72)), String(Math.floor(refreshedSettings.height * 0.85))]);
await wait(400);
ui = await waitForText('Prime Remote connected', 8);
await tapText('Device settings');
ui = await waitForText('MIDI ·', 4);
const midiSummary = ui.nodes.find((node) => node.text?.includes('MIDI ·'))?.text ?? 'MIDI status unavailable';
let midiDevices = [];
if (/MIDI · [1-9]\d* device/.test(midiSummary)) {
  await tapText('Choose device');
  await wait(250);
  ui = await dumpUi();
  midiDevices = ui.nodes
    .map((node) => node.text || node['content-desc'] || '')
    .filter((label) => / · to \d+\/from \d+/.test(label));
}
let midiConnectedName = null;
if (midiDevices.length === 1 && /HeadRush Prime/i.test(midiDevices[0]) && / · to [1-9]\d*\/from \d+/.test(midiDevices[0])) {
  await tapText(midiDevices[0]);
  await tapText('Connect');
  ui = await waitForText('MIDI · connected to', 8);
  midiConnectedName = ui.nodes.find((node) => node.text?.includes('MIDI · connected to'))?.text ?? midiDevices[0];
} else if (midiDevices.length || /MIDI · [1-9]\d* device/.test(midiSummary)) {
  run([...serialArgs, 'shell', 'input', 'keyevent', 'KEYCODE_BACK']);
  await wait(250);
}
for (let attempt = 0; attempt < 6; attempt++) {
  ui = await dumpUi();
  if (ui.nodes.some((node) => matchText(node, 'Done'))) break;
  const scrollArea = ui.nodes.filter((node) => node.scrollable === 'true' && node.bounds)
    .sort((left, right) => ((right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1])) - ((left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1])))[0];
  if (!scrollArea) break;
  const bounds = scrollArea.bounds;
  const x = Math.floor((bounds[0] + bounds[2]) / 2);
  const yStart = Math.floor(bounds[1] + (bounds[3] - bounds[1]) * 0.35);
  const yEnd = Math.floor(bounds[1] + (bounds[3] - bounds[1]) * 0.82);
  run([...serialArgs, 'shell', 'input', 'swipe', String(x), String(yStart), String(x), String(yEnd), '250']);
  await wait(300);
}
await tapText('Done');
ui = await waitForText('Prime Remote connected', 8);
await tapText('Sync effects 1–14');
ui = await waitForText('Synced +0 G D', 12);
const syncedEffects = await post('/api/prime/effects', { host });
if (syncedEffects.rigId !== connection.rigId || syncedEffects.slots?.length !== 14 ||
    syncedEffects.slots.some((slot) => slot.evidence !== 'CONFIRMED')) {
  throw new Error('Android effect sync did not return fourteen confirmed slots for the connected rig');
}
const syncedUi = await dumpUi();
const visibleEffectText = syncedUi.nodes.map((node) => node.text || node['content-desc'] || '').filter(Boolean);
for (const slot of syncedEffects.slots) {
  const expectedSlot = `SLOT ${String(slot.number).padStart(2, '0')}`;
  const expectedName = slot.name ?? 'Unread slot';
  if (!visibleEffectText.some((label) => label.includes(expectedSlot))) throw new Error(`Android effect sync did not display '${expectedSlot}'`);
  if (!visibleEffectText.some((label) => label.includes(expectedName))) throw new Error(`Android effect sync did not display '${expectedName}'`);
}
for (const evidence of ['ON · CONFIRMED', 'OFF · CONFIRMED', 'EMPTY · CONFIRMED']) {
  if (!visibleEffectText.some((label) => label.includes(evidence))) throw new Error(`Android effect sync did not display '${evidence}' state evidence`);
}
const effectsSyncScreenshot = path.join('/tmp', 'headrushprimectrl-android-effects-sync.png');
writeFileSync(effectsSyncScreenshot, captureScreen().screenshot);
const pitchPadVerification = [];
const originalPosition = await post('/api/prime/state', { host });
const originalScene = originalPosition.lastScene;
try {
  if (originalScene?.scene !== 3 || originalScene?.side !== 'B') {
    await tapPadByScene('3B');
    await waitForText('G confirmed · Switch 3B', 12);
    const neutral = await post('/api/prime/state', { host });
    if (neutral.rigId !== connection.rigId || neutral.lastScene?.scene !== 3 || neutral.lastScene?.side !== 'B') {
      throw new Error('Android G pad did not establish the verified neutral scene 3B');
    }
  }
  for (const target of [
    { note: 'D♯', side: 'B', preset: '+ Down 4' },
    { note: 'D', side: 'A', preset: '+ Down 5' },
  ]) {
    await tapText(target.note);
    await waitForText(`${target.note} confirmed · Switch 1${target.side}`, 12);
    const scene = await post('/api/prime/state', { host });
    if (scene.rigId !== connection.rigId || scene.lastScene?.scene !== 1 || scene.lastScene?.side !== target.side) {
      throw new Error(`Android pitch pad did not leave the Prime on verified ${target.note} scene 1${target.side}`);
    }
    const pitchEffects = await post('/api/prime/effects', { host });
    const dropTune = pitchEffects.slots?.find((slot) => slot.number === 2);
    const upTune = pitchEffects.slots?.find((slot) => slot.number === 3);
    if (dropTune?.name !== 'Drop Tune' || dropTune.state !== 'ON' || dropTune.evidence !== 'CONFIRMED' ||
        upTune?.name !== 'Up Tune' || upTune.state !== 'OFF' || upTune.evidence !== 'CONFIRMED') {
      throw new Error(`Android ${target.note} recall did not confirm Drop Tune ON and Up Tune OFF`);
    }
    const assignments = await post('/api/prime/scenes', { host });
    const dropScene = assignments.switches?.[1]?.[target.side.toLowerCase()]?.blocks?.find((block) => block.slot === 2);
    if (dropScene?.blockId.replaceAll('_', ' ').trim() !== 'Drop Tune' || dropScene.presetId !== target.preset || dropScene.mode !== 1) {
      throw new Error(`Prime readback for ${target.note} did not match Drop Tune preset ${target.preset}`);
    }
    pitchPadVerification.push({ target: target.note, scene: `1${target.side}`, dropTune: dropTune.state, preset: dropScene.presetId, upTune: upTune.state, confirmed: true });
  }
} finally {
  if (originalScene?.scene && ['A', 'B'].includes(originalScene.side)) {
    const restore = await post('/api/prime/scene/activate', {
      host,
      switchNumber: originalScene.scene,
      side: originalScene.side,
      rigId: connection.rigId,
    });
    if (!restore.confirmed) throw new Error(restore.message || `Could not restore the original Prime scene ${originalScene.scene}${originalScene.side}`);
  }
}

const originalStates = new Map();
for (const target of effectsToVerify) originalStates.set(target.number, await readSlot(target, connection.rigId));
const toggles = [];
let testFailure = null;
try {
  for (const target of effectsToVerify) {
    const before = originalStates.get(target.number);
    const desired = before === 'ON' ? 'OFF' : 'ON';
    await tapText(target.name);
    await waitForSlot(target, connection.rigId, desired);
    toggles.push({ number: target.number, name: target.name, before, toggled: desired, confirmed: true });
    await tapText(target.name);
    await waitForSlot(target, connection.rigId, before);
  }
} catch (error) {
  testFailure = error;
}

const restorationErrors = [];
for (const target of effectsToVerify) {
  try {
    const before = originalStates.get(target.number);
    const current = await readSlot(target, connection.rigId);
    if (current !== before) await post('/api/prime/effects/set', { host, slot: target.number, state: before, rigId: connection.rigId });
    await waitForSlot(target, connection.rigId, before);
  } catch (error) {
    restorationErrors.push(`slot ${target.number} (${target.name}): ${error.message}`);
  }
}
if (restorationErrors.length) throw new Error(`Could not restore the Android effect-test states: ${restorationErrors.join('; ')}${testFailure ? `; test error: ${testFailure.message}` : ''}`);
if (testFailure) throw testFailure;

await tapText('Restore backup');
let restoreUi;
let restoreOutcome = '';
for (let attempt = 0; attempt < 20; attempt++) {
  restoreUi = await dumpUi();
  const visible = restoreUi.nodes.map((node) => node.text || node['content-desc']).filter(Boolean);
  if (visible.some((label) => label.includes('Restore saved scene assignments?'))) {
    restoreOutcome = 'restore preview opened';
    break;
  }
  if (visible.some((label) => label.includes('No saved scene backup exists for this rig'))) {
    restoreOutcome = 'no saved backup exists for the active rig';
    break;
  }
  await wait(400);
}
if (!restoreOutcome) {
  const failureScreenshot = path.join('/tmp', 'headrushprimectrl-android-restore-ui-failure.png');
  writeFileSync(failureScreenshot, captureScreen().screenshot);
  const visible = restoreUi?.nodes.map((node) => node.text || node['content-desc']).filter(Boolean).join(' | ');
  throw new Error(`Android restore UI did not show a preview or the no-backup state. Visible: ${visible || 'none'}. Screenshot: ${failureScreenshot}`);
}
let restoreBackupId = null;
if (restoreOutcome === 'no saved backup exists for the active rig') {
  const beforeScenes = await post('/api/prime/scenes', { host });
  await tapText('Overwrite scenes…');
  await waitForText('Overwrite scene assignments');
  await tapText('Back up & preview');
  await waitForText('Review scene overwrite', 16);
  const overwriteUi = await dumpUi();
  const backupLabel = overwriteUi.nodes.map((node) => node.text || '').find((label) => label.startsWith('Backup · '));
  if (!backupLabel) throw new Error('Android did not display the durable backup ID in the overwrite preview');
  restoreBackupId = backupLabel.match(/Backup · ([A-Za-z0-9-]+)/)?.[1] ?? null;
  await tapText('Close');
  await waitForText('Restore backup', 8);
  const afterScenes = await post('/api/prime/scenes', { host });
  if (stableStringify(beforeScenes.switches) !== stableStringify(afterScenes.switches)) {
    throw new Error('Preparing the phone backup changed the Prime scene assignments; the preview was canceled without applying');
  }
  await tapText('Restore backup');
  restoreOutcome = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    restoreUi = await dumpUi();
    if (restoreUi.nodes.some((node) => matchText(node, 'Restore saved scene assignments?'))) {
      restoreOutcome = 'backup created without rig writes; restore preview opened';
      break;
    }
    await wait(400);
  }
  if (!restoreOutcome) throw new Error('The newly saved phone backup did not open in the restore preview');
}
if (restoreOutcome === 'restore preview opened' || restoreOutcome === 'backup created without rig writes; restore preview opened') {
  for (const label of ['Restore and save', 'Delete backup', 'Cancel', 'Switch 1']) {
    if (!restoreUi.nodes.some((node) => matchText(node, label))) throw new Error(`Restore preview is missing '${label}'`);
  }
  const backupLabel = restoreUi.nodes.map((node) => node.text || '').find((label) => label.startsWith('Backup '));
  const previewBackupId = backupLabel?.match(/Backup ([A-Za-z0-9-]+)/)?.[1] ?? restoreBackupId;
  const currentScenes = await post('/api/prime/scenes', { host });
  let backupMatchesCurrent = false;
  if (previewBackupId) {
    try {
      backupMatchesCurrent = backupMatchesPrime(readInstalledBackup(previewBackupId), currentScenes);
    } catch {
      backupMatchesCurrent = false;
    }
  }
  await tapText('Delete backup');
  await waitForText('Delete this scene backup?');
  await tapText('Keep backup');
  await waitForText('Restore saved scene assignments?');
  if (backupMatchesCurrent) {
    await tapText('Restore and save');
    await waitForText('Restore RESTORED', 16);
    const afterRestore = await post('/api/prime/scenes', { host });
    if (currentScenes.rigId !== afterRestore.rigId ||
        stableStringify(currentScenes.switches) !== stableStringify(afterRestore.switches)) {
      throw new Error('The identical-backup restore changed Prime scene assignments');
    }
    restoreOutcome = `identical-backup restore confirmed with no scene changes; delete confirmation kept backup ${previewBackupId}`;
  } else {
    await tapText('Cancel');
    restoreOutcome = `preview and delete confirmation verified; backup ${previewBackupId ?? '(ID unavailable)'} kept; restore canceled because the saved snapshot was not proven identical`;
  }
}

const { screenshot } = captureScreen();
const output = path.join('/tmp', 'headrushprimectrl-android-live.png');
writeFileSync(output, screenshot);
console.log(`Live Android UI verified on ${device.details}; Prime Remote connected, demo mode off, screenshot: ${output}`);
console.log(`Android MIDI refresh: ${midiSummary}; devices: ${JSON.stringify(midiDevices)}${midiConnectedName ? `; connected: ${midiConnectedName}` : ''}`);
console.log(`Android pitch-pad recall confirmed by Prime readback over ${midiConnectedName ? 'USB MIDI' : 'Prime Remote Wi-Fi'}: ${JSON.stringify(pitchPadVerification)}`);
console.log(`Android UI effect sync confirmed ${syncedEffects.slots.length}/14 Prime slots with every slot label visible; screenshot: ${effectsSyncScreenshot}`);
console.log(`Android effect controls toggled and restored: ${JSON.stringify(toggles)}`);
console.log(`Android backup restore UI: ${restoreOutcome}`);
console.log(`Visible controls: ${labels.filter((label) => /D♯|switch 1B|EFFECTS|Acoust Sim|D1 Dist|Sync effects|Overwrite scenes|Restore backup/.test(label)).join(' | ')}`);

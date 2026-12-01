import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const localProperties = '/home/kyz/go/src/music_analyzer_obs_plugin/android/local.properties';
const sdk = readFileSync(localProperties, 'utf8').match(/^sdk\.dir=(.+)$/m)?.[1];
if (!sdk) throw new Error(`Android SDK path was not found in ${localProperties}`);

const adb = path.join(sdk, 'platform-tools/adb');
const devicesResult = spawnSync(adb, ['devices', '-l'], { encoding: 'utf8' });
if (devicesResult.error) throw devicesResult.error;
if (devicesResult.status !== 0) throw new Error((devicesResult.stderr || 'Could not inspect Android devices').trim());

const devices = devicesResult.stdout.split('\n').slice(1).map((line) => line.trim()).filter(Boolean).map((line) => {
  const [serial, state, ...details] = line.split(/\s+/);
  return { serial, state, details: details.join(' ') };
}).filter((device) => device.state === 'device');
if (devices.length !== 1 || !/itel/i.test(devices[0].details)) {
  throw new Error(`Expected one authorized itel; found ${devices.length ? devices.map((device) => device.details).join('; ') : 'none'}`);
}

const [device] = devices;
const serial = ['-s', device.serial];
const wake = spawnSync(adb, [...serial, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'], { encoding: 'utf8' });
if (wake.error) throw wake.error;
if (wake.status !== 0) throw new Error((wake.stderr || 'Could not wake the Android display').trim());
await new Promise((resolve) => setTimeout(resolve, 500));
const unlock = spawnSync(adb, [...serial, 'shell', 'input', 'swipe', '640', '760', '640', '200', '300'], { encoding: 'utf8' });
if (unlock.error) throw unlock.error;
if (unlock.status !== 0) throw new Error((unlock.stderr || 'Could not dismiss the swipe lock screen').trim());
await new Promise((resolve) => setTimeout(resolve, 300));
const launch = spawnSync(adb, [...serial, 'shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity'], { encoding: 'utf8' });
if (launch.error) throw launch.error;
if (launch.status !== 0) throw new Error((launch.stderr || 'Could not foreground Prime Controller').trim());
await new Promise((resolve) => setTimeout(resolve, 1200));

function capture(filename) {
  const result = spawnSync(adb, [...serial, 'exec-out', 'screencap', '-p'], {
    encoding: null,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || 'Could not capture the Android screen').toString().trim());
  if (!Buffer.isBuffer(result.stdout) || result.stdout.length < 24) throw new Error('The itel did not return a valid screenshot');
  writeFileSync(filename, result.stdout);
  console.log(`Captured ${result.stdout.readUInt32BE(16)}×${result.stdout.readUInt32BE(20)} Android screen from ${device.details}: ${filename}`);
}

function dumpUi() {
  const devicePath = '/sdcard/headrushprimectrl-android-ui.xml';
  const dump = spawnSync(adb, [...serial, 'shell', 'uiautomator', 'dump', devicePath], { encoding: 'utf8' });
  if (dump.error) throw dump.error;
  if (dump.status !== 0) throw new Error((dump.stderr || 'Could not read the Android accessibility tree').trim());
  const readback = spawnSync(adb, [...serial, 'exec-out', 'cat', devicePath], { encoding: 'utf8' });
  if (readback.error) throw readback.error;
  if (readback.status !== 0) throw new Error((readback.stderr || 'Could not read the Android accessibility tree').trim());
  return readback.stdout;
}

const outputDirectory = process.env.TMPDIR || '/tmp';
const xml = dumpUi();
capture(path.join(outputDirectory, 'headrushprimectrl-android-song-list.png'));
const nodes = [...xml.matchAll(/<node\b([^>]*)>/g)].map((match) => {
  const attributes = Object.fromEntries([...match[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((item) => [item[1], item[2]]));
  const bounds = attributes.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  return { description: attributes['content-desc'] ?? '', bounds: bounds?.slice(1).map(Number) ?? null };
});
const edit = nodes.find((node) => node.description.startsWith('Edit ') && node.bounds);
if (!edit) throw new Error('No visible song Edit control was found in the tablet accessibility tree');
const [left, top, right, bottom] = edit.bounds;
const tap = spawnSync(adb, [...serial, 'shell', 'input', 'tap', String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))], { encoding: 'utf8' });
if (tap.error) throw tap.error;
if (tap.status !== 0) throw new Error((tap.stderr || 'Could not open the song editor').trim());

try {
  await new Promise((resolve) => setTimeout(resolve, 450));
  const editor = dumpUi();
  if (!editor.includes('Edit song') || !editor.includes('Delete song')) {
    throw new Error('The song editor did not expose its edit title and delete control');
  }
  capture(path.join(outputDirectory, 'headrushprimectrl-android-song-edit.png'));
} finally {
  const back = spawnSync(adb, [...serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], { encoding: 'utf8' });
  if (back.error) throw back.error;
  if (back.status !== 0) throw new Error((back.stderr || 'Could not close the song editor').trim());
}

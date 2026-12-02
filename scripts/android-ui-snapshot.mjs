import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';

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
await new Promise((resolve) => setTimeout(resolve, 2500));

function visiblePixelRatio(image) {
  if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('The itel did not return a PNG screenshot');
  let width;
  let height;
  let bitDepth;
  let colorType;
  let interlace;
  const compressed = [];
  for (let offset = 8; offset + 12 <= image.length;) {
    const length = image.readUInt32BE(offset);
    const type = image.toString('ascii', offset + 4, offset + 8);
    const data = image.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      compressed.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += length + 12;
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!width || !height || bitDepth !== 8 || !channels || interlace !== 0) {
    throw new Error(`Unsupported Android PNG format: ${width}×${height}, depth ${bitDepth}, color type ${colorType}`);
  }
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(compressed));
  const previous = new Uint8Array(stride);
  let cursor = 0;
  let visible = 0;
  let samples = 0;
  const paeth = (a, b, c) => {
    const estimate = a + b - c;
    const da = Math.abs(estimate - a);
    const db = Math.abs(estimate - b);
    const dc = Math.abs(estimate - c);
    return da <= db && da <= dc ? a : db <= dc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[cursor++];
    const row = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? row[x - channels] : 0;
      const above = previous[x];
      const upperLeft = x >= channels ? previous[x - channels] : 0;
      const value = raw[cursor++];
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = Math.floor((left + above) / 2);
      else if (filter === 4) predictor = paeth(left, above, upperLeft);
      else if (filter !== 0) throw new Error(`Unsupported Android PNG row filter: ${filter}`);
      row[x] = (value + predictor) & 0xff;
    }

    if (y % 4 === 0) {
      for (let x = 0; x < stride; x += channels * 4) {
        const brightness = row[x] * 0.2126 + row[x + 1] * 0.7152 + row[x + 2] * 0.0722;
        const alpha = channels === 4 ? row[x + 3] : 255;
        if (alpha > 64 && brightness > 85) visible++;
        samples++;
      }
    }
    previous.set(row);
  }
  return visible / samples;
}

async function capture(filename, reopenOnBlank = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = spawnSync(adb, [...serial, 'exec-out', 'screencap', '-p'], {
      encoding: null,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error((result.stderr || 'Could not capture the Android screen').toString().trim());
    if (!Buffer.isBuffer(result.stdout) || result.stdout.length < 24) throw new Error('The itel did not return a valid screenshot');
    const visible = visiblePixelRatio(result.stdout);
    if (visible >= 0.01) {
      writeFileSync(filename, result.stdout);
      console.log(`Captured ${result.stdout.readUInt32BE(16)}×${result.stdout.readUInt32BE(20)} Android screen from ${device.details} (${(visible * 100).toFixed(1)}% visible content): ${filename}`);
      return;
    }
    if (attempt < 2) {
      if (reopenOnBlank) {
        const reopen = spawnSync(adb, [...serial, 'shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity'], { encoding: 'utf8' });
        if (reopen.error) throw reopen.error;
        if (reopen.status !== 0) throw new Error((reopen.stderr || 'Could not redraw Prime Controller').trim());
      }
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
  }
  throw new Error('The Android screen stayed blank after three captures');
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
await capture(path.join(outputDirectory, 'headrushprimectrl-android-song-list.png'), true);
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
  await capture(path.join(outputDirectory, 'headrushprimectrl-android-song-edit.png'));
} finally {
  const back = spawnSync(adb, [...serial, 'shell', 'input', 'keyevent', 'KEYCODE_BACK'], { encoding: 'utf8' });
  if (back.error) throw back.error;
  if (back.status !== 0) throw new Error((back.stderr || 'Could not close the song editor').trim());
}

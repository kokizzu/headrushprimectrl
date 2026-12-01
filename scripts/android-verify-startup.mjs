import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const sdkConfig = '/home/kyz/go/src/music_analyzer_obs_plugin/android/local.properties';
const sdk = readFileSync(sdkConfig, 'utf8').match(/^sdk\.dir=(.+)$/m)?.[1];
if (!sdk) throw new Error(`Android SDK path was not found in ${sdkConfig}`);
const adb = path.join(sdk, 'platform-tools/adb');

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
function captureScreen() {
  const screenshot = run([...serialArgs, 'exec-out', 'screencap', '-p'], { encoding: null, maxBuffer: 16 * 1024 * 1024 });
  if (!Buffer.isBuffer(screenshot) || screenshot.length < 24) throw new Error('The itel did not return a valid screenshot');
  const width = screenshot.readUInt32BE(16);
  const height = screenshot.readUInt32BE(20);
  if (width < 100 || height < 100) throw new Error(`The itel reported an invalid screen size ${width}x${height}`);
  return { screenshot, width, height };
}

run([...serialArgs, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
const { width, height } = captureScreen();
run([...serialArgs, 'shell', 'input', 'swipe', String(Math.floor(width / 2)), String(Math.floor(height * 0.9)), String(Math.floor(width / 2)), String(Math.floor(height * 0.15)), '350']);
await new Promise((resolve) => setTimeout(resolve, 800));
run([...serialArgs, 'shell', 'am', 'force-stop', 'dev.kokizzu.headrushprime']);
console.log(run([...serialArgs, 'shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity']).trim());
await new Promise((resolve) => setTimeout(resolve, 5000));
const activity = run([...serialArgs, 'shell', 'dumpsys', 'activity', 'activities']);
const foreground = activity.split('\n').filter((line) => /mResumedActivity|topResumedActivity|dev\.kokizzu\.headrushprime/.test(line));
console.log(`Activity state:\n${foreground.join('\n') || 'no Prime Controller activity reported'}`);
const appPid = run([...serialArgs, 'shell', 'pidof', 'dev.kokizzu.headrushprime']).trim();
if (!appPid) {
  const crash = run([...serialArgs, 'logcat', '-d', '-t', '200', '-s', 'AndroidRuntime:E']);
  throw new Error(`Prime Controller did not stay running. Recent AndroidRuntime errors:\n${crash || 'none captured'}`);
}
const { screenshot } = captureScreen();
if (screenshot.length < 1024) throw new Error('The itel did not return a valid startup screenshot');
const output = path.join('/tmp', 'headrushprimectrl-android-startup.png');
writeFileSync(output, screenshot);
const appLog = run([...serialArgs, 'logcat', '-d', '-t', '1000', '-s', 'PrimeController:I']).trim();
console.log(`Prime Controller startup log:\n${appLog || 'no connection result was logged'}`);
console.log(`Prime Controller process ${appPid} is running on ${device.details}; startup screenshot: ${output}`);
const latestConnectionResult = appLog.split('\n').filter((line) => line.includes('Prime Remote startup connection ')).at(-1) ?? '';
if (!latestConnectionResult.includes('Prime Remote startup connection confirmed')) {
  throw new Error(latestConnectionResult.includes('Prime Remote startup connection failed')
    ? 'Automatic Prime Remote connection failed; see the app error above.'
    : 'The app process is running, but startup connection has not completed; unlock the device and inspect the visible status.');
}

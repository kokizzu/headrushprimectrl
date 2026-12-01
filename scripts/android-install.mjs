import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const apk = path.join(root, 'artifacts/headrush-prime-controller-debug.apk');
const localProperties = '/home/kyz/go/src/music_analyzer_obs_plugin/android/local.properties';

if (!existsSync(apk)) {
  console.error(`Build the debug APK first; missing ${apk}`);
  process.exit(2);
}

let sdk;
try {
  sdk = readFileSync(localProperties, 'utf8').match(/^sdk\.dir=(.+)$/m)?.[1];
} catch (error) {
  console.error(`Cannot read the shared Android SDK config: ${error.message}`);
  process.exit(2);
}

if (!sdk) {
  console.error(`Android SDK path was not found in ${localProperties}`);
  process.exit(2);
}

const adb = path.join(sdk, 'platform-tools/adb');

function run(args) {
  const result = spawnSync(adb, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout.trim();
}

try {
  const devices = run(['devices', '-l'])
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, state, ...details] = line.split(/\s+/);
      return { serial, state, details: details.join(' ') };
    })
    .filter((device) => device.state === 'device');

  if (devices.length !== 1) {
    throw new Error(`Expected one authorized Android device; found ${devices.length}. Check adb devices.`);
  }

  const [device] = devices;
  if (!/itel/i.test(device.details)) {
    throw new Error(`Connected device is not identified as itel: ${device.details || device.serial}`);
  }

  console.log(`Installing on ${device.details || device.serial}`);
  console.log(run(['-s', device.serial, 'install', '-r', apk]));
  console.log(run(['-s', device.serial, 'shell', 'am', 'start', '-n', 'dev.kokizzu.headrushprime/.MainActivity']));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

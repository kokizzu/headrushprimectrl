import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

function run(binary, args = []) {
  const result = spawnSync(binary, args, { encoding: 'utf8' });
  if (result.error) return `unavailable (${result.error.code})`;
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return output || `exit ${result.status}`;
}

console.log(`java:\n${run('java', ['-version'])}`);
console.log(`gradle:\n${run('gradle', ['--version'])}`);

let sdk = '';
try {
  const localProperties = readFileSync(
    '/home/kyz/go/src/music_analyzer_obs_plugin/android/local.properties',
    'utf8',
  );
  sdk = localProperties.match(/^sdk\.dir=(.+)$/m)?.[1] ?? '';
} catch (error) {
  console.log(`shared Android SDK config: ${error.code ?? error.message}`);
}

if (!sdk) {
  console.log('shared Android SDK: not configured');
} else {
  console.log(`shared Android SDK: ${sdk}`);
  try {
    console.log(`platforms: ${readdirSync(`${sdk}/platforms`).join(', ')}`);
  } catch (error) {
    console.log(`platforms: ${error.code ?? error.message}`);
  }
  console.log(`adb devices:\n${run(`${sdk}/platform-tools/adb`, ['devices', '-l'])}`);
  console.log(`emulator AVDs:\n${run(`${sdk}/emulator/emulator`, ['-list-avds'])}`);
}

console.log(`USB devices:\n${run('lsusb')}`);

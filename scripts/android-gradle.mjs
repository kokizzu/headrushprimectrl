import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const androidDir = path.join(root, 'android');
const sharedAndroid = '/home/kyz/go/src/music_analyzer_obs_plugin/android';
const sharedBuild = '/home/kyz/go/src/music_analyzer_obs_plugin/build';
const task = process.argv[2];
const allowedTasks = new Set(['assembleDebug', 'testDebugUnitTest']);

if (!allowedTasks.has(task)) {
  console.error('usage: make android-build | make android-test');
  process.exit(2);
}

const localPropertiesPath = path.join(sharedAndroid, 'local.properties');
const localProperties = readFileSync(localPropertiesPath, 'utf8');
const sdk = localProperties.match(/^sdk\.dir=(.+)$/m)?.[1];
if (!sdk || !existsSync(sdk)) {
  console.error(`Shared Android SDK is missing: ${sdk ?? localPropertiesPath}`);
  process.exit(2);
}

const gradle = path.join(sharedBuild, 'gradle/gradle-8.10.2/bin/gradle');
if (!existsSync(gradle)) {
  console.error(`Shared Gradle 8.10.2 is missing: ${gradle}`);
  process.exit(2);
}

writeFileSync(path.join(androidDir, 'local.properties'), `sdk.dir=${sdk}\n`);
const result = spawnSync(
  gradle,
  ['--no-daemon', '-p', androidDir, `:app:${task}`],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk },
  },
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);

if (task === 'assembleDebug') {
  const built = path.join(androidDir, 'app/build/outputs/apk/debug/app-debug.apk');
  const artifactDir = path.join(root, 'artifacts');
  const artifact = path.join(artifactDir, 'headrush-prime-controller-debug.apk');
  if (!existsSync(built)) {
    console.error(`Gradle completed but APK was not found: ${built}`);
    process.exit(1);
  }
  mkdirSync(artifactDir, { recursive: true });
  copyFileSync(built, artifact);
  console.log(`APK: ${artifact}`);
}

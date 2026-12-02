import { execFileSync } from 'node:child_process';

const remoteUrl = 'ssh://git@github.com/kokizzu/headrushprimectrl';
const allowed = [
  '.gitignore',
  'GOAL.md',
  'Makefile',
  'README.md',
  'docs/images/android-controller.png',
  'docs/images/web-controller.png',
  'android/build.gradle',
  'android/settings.gradle',
  'android/gradle.properties',
  'android/app/build.gradle',
  'android/app/src/main/AndroidManifest.xml',
  'android/app/src/main/java/dev/kokizzu/headrushprime/MainActivity.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/data/PerformanceStore.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/data/SceneBackupFileStore.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/domain/PerformanceModel.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/domain/PitchRecallCoordinator.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/domain/PitchScenePlanBuilder.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/domain/SceneOverwriteService.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/midi/AndroidMidiController.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/remote/PrimeRemoteClient.kt',
  'android/app/src/main/java/dev/kokizzu/headrushprime/remote/PrimeWebRemote.kt',
  'android/app/src/test/java/dev/kokizzu/headrushprime/domain/PerformanceModelTest.kt',
  'android/app/src/test/java/dev/kokizzu/headrushprime/domain/PitchRecallCoordinatorTest.kt',
  'android/app/src/test/java/dev/kokizzu/headrushprime/domain/PitchScenePlanBuilderTest.kt',
  'android/app/src/test/java/dev/kokizzu/headrushprime/domain/SceneOverwriteServiceTest.kt',
  'android/app/src/test/java/dev/kokizzu/headrushprime/remote/PrimeRemoteClientTest.kt',
  'android/app/src/test/java/dev/kokizzu/headrushprime/remote/PrimeWebRemoteTest.kt',
  'make/android.mk',
  'make/repo.mk',
  'make/web.mk',
  'scripts/android-install.mjs',
  'scripts/android-ui-snapshot.mjs',
  'scripts/android-setlist-ui-smoke.mjs',
  'scripts/android-verify-startup.mjs',
  'scripts/android-live-ui-verify.mjs',
  'scripts/android-gradle.mjs',
  'scripts/prime-report.mjs',
  'scripts/repo-state.mjs',
  'scripts/repo-publish.mjs',
  'scripts/readme-screenshots.mjs',
  'scripts/toolchain-report.mjs',
  'scripts/web-open.mjs',
  'scripts/web-restart.mjs',
  'scripts/web-server.mjs',
  'scripts/web-test.mjs',
  'scripts/web-operation.mjs',
  'scripts/web-verify-dsharp.mjs',
  'scripts/web-verify-latches.mjs',
  'web/app.css',
  'web/app.js',
  'web/backup-store.mjs',
  'web/index.html',
  'web/prime-api.mjs',
  'web/prime-api.test.mjs',
];

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
  } catch (error) {
    if (allowFailure) return '';
    throw error;
  }
}

function verifyPrimary() {
  const branch = git(['branch', '--show-current']);
  const upstream = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const configuredRemote = git(['remote', 'get-url', 'origin']);
  if (branch !== 'main' || upstream !== 'origin/main' || configuredRemote !== remoteUrl) {
    throw new Error(`Refusing repository operation outside verified primary: branch=${branch}, upstream=${upstream}, origin=${configuredRemote}`);
  }
}

function verifyStagedPaths() {
  const names = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  const unexpected = names.filter((name) => !allowed.includes(name));
  if (unexpected.length) throw new Error(`Unexpected staged paths: ${unexpected.join(', ')}`);
  return names;
}

function cleanCheck() {
  git(['diff', '--cached', '--check']);
  const unstaged = git(['diff', '--name-only']).split('\n').filter(Boolean);
  if (unstaged.length) throw new Error(`Unstaged tracked changes remain: ${unstaged.join(', ')}`);
}

const operation = process.argv[2];
verifyPrimary();

if (operation === 'stage') {
  const status = git(['status', '--porcelain=v1', '--untracked-files=all']);
  const unknown = status.split('\n').filter(Boolean).map((line) => line.slice(3))
    .filter((name) => !allowed.includes(name));
  if (unknown.length) throw new Error(`Refusing to stage while unrelated paths are present: ${unknown.join(', ')}`);
  git(['add', '--', ...allowed]);
  console.log(`Staged ${verifyStagedPaths().length} explicit project paths on main.`);
} else if (operation === 'review') {
  const names = verifyStagedPaths();
  cleanCheck();
  console.log(git(['diff', '--cached', '--stat']));
  console.log(`staged paths (${names.length}):\n${names.join('\n')}`);
} else if (operation === 'review-file') {
  const file = process.argv[3];
  const names = verifyStagedPaths();
  cleanCheck();
  if (!file || !names.includes(file)) throw new Error(`Pass one staged path using FILE=<path>; staged paths: ${names.join(', ')}`);
  console.log(git(['diff', '--cached', '--no-ext-diff', '--', file]));
} else if (operation === 'review-diff') {
  verifyStagedPaths();
  cleanCheck();
  console.log(git(['diff', '--cached', '--no-ext-diff']));
} else if (operation === 'review-files') {
  const files = process.argv.slice(3);
  const names = verifyStagedPaths();
  cleanCheck();
  if (!files.length || files.some((file) => !names.includes(file))) {
    throw new Error(`Review paths must be staged. Staged paths: ${names.join(', ')}`);
  }
  for (const file of files) {
    console.log(`\n===== ${file} =====\n`);
    console.log(git(['diff', '--cached', '--no-ext-diff', '--', file]));
  }
} else if (operation === 'commit') {
  const names = verifyStagedPaths();
  cleanCheck();
  if (!names.length) throw new Error('No staged changes to commit');
  const message = process.argv.slice(3).join(' ').trim() || 'Document controller with Android and web screenshots';
  git(['commit', '-m', message]);
  console.log(`Committed ${names.length} validated project paths: ${message}`);
} else if (operation === 'push') {
  cleanCheck();
  if (git(['status', '--porcelain=v1', '--untracked-files=all'])) throw new Error('Working tree is not clean after commit; refusing to push');
  git(['push']);
  console.log('Pushed main to its tracked upstream.');
} else {
  throw new Error('usage: make repo-stage | repo-review | repo-review-file FILE=<path> | repo-review-diff | repo-commit | repo-push');
}

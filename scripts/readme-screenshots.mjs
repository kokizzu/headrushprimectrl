import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = path.join(root, 'docs/images');
const androidSource = path.join(process.env.TMPDIR || os.tmpdir(), 'headrushprimectrl-android-song-list.png');
const androidTarget = path.join(outputDirectory, 'android-controller.png');
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'headrush-readme-'));
const webTarget = path.join(outputDirectory, 'web-controller.png');

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error(`The isolated web server exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(300) });
      if (response.ok) return;
    } catch { /* Retry while the local server starts. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The isolated web server did not become ready within six seconds');
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timeout = setTimeout(resolve, 2000);
    child.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

let server;
try {
  const android = await stat(androidSource).catch(() => null);
  if (!android?.isFile() || android.size < 1000) {
    throw new Error(`Android screenshot missing at ${androidSource}; capture it first with make android-ui-snapshot`);
  }
  await mkdir(outputDirectory, { recursive: true });
  await copyFile(androidSource, androidTarget);

  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  server = spawn(process.execPath, ['scripts/web-server.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      PRIME_CONTROLLER_HOST: '127.0.0.1',
      PRIME_CONTROLLER_PORT: String(port),
      PRIME_CONTROLLER_DB: path.join(tempDirectory, 'screenshot-state.sqlite'),
    },
    stdio: 'ignore',
  });
  await waitForServer(url, server);

  const profile = path.join(tempDirectory, 'firefox-profile');
  await mkdir(profile);
  const capture = spawnSync('firefox', [
    '--headless',
    '--no-remote',
    '--profile', profile,
    '--screenshot', webTarget,
    '--window-size=1440,1050',
    url,
  ], { cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
  if (capture.error) throw capture.error;
  if (capture.status !== 0) {
    throw new Error((capture.stderr || capture.stdout || `Firefox exited with status ${capture.status}`).trim());
  }

  const web = await readFile(webTarget);
  if (web.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || web.length < 10000) {
    throw new Error('Firefox did not produce a valid web screenshot');
  }
  console.log(`Saved Android screenshot (${android.size} bytes): ${androidTarget}`);
  console.log(`Saved web screenshot (${web.readUInt32BE(16)}×${web.readUInt32BE(20)}, ${web.length} bytes): ${webTarget}`);
} finally {
  if (server) await stopChild(server);
  await rm(tempDirectory, { recursive: true, force: true });
}

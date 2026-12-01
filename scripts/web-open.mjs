import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PRIME_CONTROLLER_PORT || 8765);
const url = `http://127.0.0.1:${port}/`;
const stateDir = path.join(os.homedir(), '.local/state/headrushprimectrl');
const pidFile = path.join(stateDir, 'web-server.pid');

async function isReady() {
  try {
    const response = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(350) });
    return response.ok;
  } catch {
    return false;
  }
}

async function spawnDetached(binary, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(binary, args, { cwd: root, detached: true, stdio: 'ignore', ...options });
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid);
    });
    child.once('error', () => resolve(null));
  });
}

if (!(await isReady())) {
  await mkdir(stateDir, { recursive: true });
  const pid = await spawnDetached(process.execPath, ['scripts/web-server.mjs']);
  if (!pid) throw new Error('Could not start the local web controller server');
  await writeFile(pidFile, `${pid}\n`, { mode: 0o600 });
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await isReady()) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('The local web controller did not become ready within five seconds');
}

const opened = await spawnDetached('firefox', ['--new-tab', url]);
if (!opened) {
  const fallback = await spawnDetached('xdg-open', [url]);
  if (!fallback) throw new Error(`The web controller is ready at ${url}, but Firefox and xdg-open could not be launched`);
  console.log(`Opened the controller in the system browser: ${url}`);
} else {
  console.log(`Opened Firefox at ${url}`);
}

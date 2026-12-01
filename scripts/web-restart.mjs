import { spawnSync } from 'node:child_process';
import { readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PRIME_CONTROLLER_PORT || 8765);
const planFile = path.join(process.env.TMPDIR || '/tmp', 'headrushprimectrl-web-restart-plan.json');

function listeningPids() {
  const result = spawnSync('ss', ['-ltnp'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || 'Could not inspect local listeners').trim());
  const escapedPort = String(port).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lines = result.stdout.split('\n').filter((line) => line.startsWith('LISTEN') && new RegExp(`:${escapedPort}\\s`).test(line));
  const pids = [];
  for (const line of lines) {
    for (const match of line.matchAll(/\bpid=(\d+)/g)) pids.push(Number(match[1]));
  }
  return [...new Set(pids)];
}

async function verifyOwnedServer(pid) {
  const args = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
  const cwd = await realpath(`/proc/${pid}/cwd`);
  const scriptPaths = ['scripts/web-server.mjs', path.join(root, 'scripts/web-server.mjs')];
  if (cwd !== root || !args.some((arg) => scriptPaths.includes(arg))) {
    throw new Error(`Refusing to stop PID ${pid}; port ${port} is not owned by this repository's web server`);
  }
  return args;
}

function plannedPids() {
  const pids = listeningPids();
  if (pids.length > 1) throw new Error(`Refusing to restart: multiple processes are listening on port ${port}`);
  return pids;
}

const operation = process.argv[2];
if (operation === 'plan') {
  const [pid] = plannedPids();
  const plan = { pid: pid ?? 0, port, root };
  if (pid) {
    const args = await verifyOwnedServer(pid);
    plan.args = args;
    await writeFile(planFile, `${JSON.stringify(plan)}\n`, { mode: 0o600 });
    console.log(`Plan: stop PID ${pid} (${args.join(' ')}) from this repository, start the current bridge, and open Firefox at http://127.0.0.1:${port}/.`);
  } else {
    await writeFile(planFile, `${JSON.stringify(plan)}\n`, { mode: 0o600 });
    console.log(`Plan: port ${port} is free; start the current bridge and open Firefox at http://127.0.0.1:${port}/.`);
  }
} else if (operation === 'apply') {
  let plan;
  try {
    plan = JSON.parse(await readFile(planFile, 'utf8'));
  } catch {
    throw new Error('Run make web-restart-plan and review its output before restarting');
  }
  if (plan.port !== port || plan.root !== root || !Number.isInteger(plan.pid) || plan.pid < 0) {
    throw new Error('The saved restart preview does not match this repository and port; run make web-restart-plan again');
  }
  const [pid] = plannedPids();
  if ((pid ?? 0) !== plan.pid) throw new Error(`The listener changed after preview (reviewed ${plan.pid}, current ${pid ?? 0}); run make web-restart-plan again`);
  if (pid) {
    const args = await verifyOwnedServer(pid);
    if (JSON.stringify(args) !== JSON.stringify(plan.args)) throw new Error(`PID ${pid} changed after preview; run make web-restart-plan again`);
    process.kill(pid, 'SIGTERM');
    for (let attempt = 0; attempt < 50; attempt++) {
      if (!listeningPids().includes(pid)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (attempt === 49) throw new Error(`Controller web server PID ${pid} did not stop after SIGTERM`);
    }
    console.log(`Stopped the previous controller web server (PID ${pid}).`);
  }
  await unlink(planFile);
  const opened = spawnSync(process.execPath, ['scripts/web-open.mjs'], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'inherit',
  });
  if (opened.error) throw opened.error;
  if (opened.status !== 0) process.exit(opened.status ?? 1);
} else {
  throw new Error('usage: node scripts/web-restart.mjs plan | apply');
}

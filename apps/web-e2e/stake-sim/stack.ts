/**
 * Starts (or stops) the simulated hub.
 *
 *   pnpm --filter @ward-comms/web-e2e exec tsx stake-sim/stack.ts up      # fresh database, everything running
 *   pnpm --filter @ward-comms/web-e2e exec tsx stake-sim/stack.ts restart # same database, new code
 *   pnpm --filter @ward-comms/web-e2e exec tsx stake-sim/stack.ts play    # six simulated months
 *   pnpm --filter @ward-comms/web-e2e exec tsx stake-sim/stack.ts down
 *
 * Needs Postgres and Redis on this machine and libfaketime (Debian/Ubuntu:
 * apt-get install faketime). `up` builds the web app for production, because
 * that is what people use.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  API_PORT,
  WEB_PORT,
  clockFile,
  onSimClock,
  outsideUrl,
  repoRoot,
  runDir,
  simEnv,
  simRoot,
  webUrl,
  apiUrl,
} from './env';

const env = simEnv();
const pidFile = path.join(runDir, 'pids.json');
const guard = `--import ${path.join(simRoot, 'no-outside-calls.mjs')}`;

function run(cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}): void {
  execFileSync('pnpm', ['exec', ...args], { cwd, env: { ...env, ...extra }, stdio: 'inherit' });
}

/** Starts one process in its own group and remembers its pid, so `down` stops only what this script started. */
function start(name: string, cwd: string, args: string[], extra: NodeJS.ProcessEnv): number {
  const out = openSync(path.join(runDir, `${name}.log`), 'a');
  const child = spawn(process.execPath, args, {
    cwd,
    env: extra,
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  if (!child.pid) throw new Error(`Could not start ${name}.`);
  return child.pid;
}

function down(): void {
  if (!existsSync(pidFile)) return;
  const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as Record<string, number>;
  for (const pid of Object.values(pids)) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  rmSync(pidFile);
}

async function waitFor(url: string, name: string): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (
      await fetch(url).then(
        (r) => r.status < 500,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${name} did not start; see ${path.join(runDir, `${name}.log`)}.`);
}

async function up(fresh: boolean): Promise<void> {
  down();
  if (fresh) {
    rmSync(runDir, { recursive: true, force: true });
    mkdirSync(runDir, { recursive: true });
    writeFileSync(clockFile, '+0s');
    const database = path.join(repoRoot, 'packages', 'database');
    run(database, ['prisma', 'generate']);
    run(database, ['prisma', 'migrate', 'reset', '--force', '--skip-seed', '--skip-generate']);
    run(database, ['tsx', 'prisma/seed.ts']);
    run(database, ['tsx', 'prisma/seed-bootstrap.ts']);
  }
  const skipBuild = process.argv.includes('--no-build');
  const web = path.join(repoRoot, 'apps', 'web');
  if ((fresh && !skipBuild) || process.argv.includes('--build')) {
    run(web, ['nuxt', 'build'], { NITRO_PRESET: 'node-server' });
  }

  const clocked = onSimClock({ ...env, NODE_OPTIONS: guard });
  const tsx = ['--import', 'tsx'];
  const pids: Record<string, number> = {
    outside: start(
      'outside',
      simRoot,
      [...tsx, path.join(simRoot, 'outside-world.ts')],
      onSimClock(env),
    ),
  };
  await waitFor(`${outsideUrl}/control/ping`, 'outside');
  pids.api = start('api', path.join(repoRoot, 'apps/api'), [...tsx, 'src/main.ts'], clocked);
  pids.worker = start(
    'worker',
    path.join(repoRoot, 'apps/worker'),
    [...tsx, 'src/main.ts'],
    clocked,
  );
  pids.web = start('web', repoRoot, [path.join(repoRoot, '.vercel/output/server/index.mjs')], {
    ...clocked,
    PORT: String(WEB_PORT),
    NITRO_PORT: String(WEB_PORT),
    HOST: '127.0.0.1',
  });
  writeFileSync(pidFile, JSON.stringify(pids));
  await Promise.all([waitFor(`${apiUrl}/health`, 'api'), waitFor(`${webUrl}/login`, 'web')]);
  console.log(`The simulated hub is up: web ${WEB_PORT}, api ${API_PORT}.`);
}

const command = process.argv[2];
if (command === 'down') down();
else if (command === 'up' || command === 'restart') await up(command === 'up');
else if (command === 'play' || command === 'look') {
  // The people's own devices follow the simulated date too, and sit in the wards' time zone.
  const file = path.join(simRoot, command === 'play' ? 'run.ts' : 'look.ts');
  const { status } = spawnSync(
    process.execPath,
    ['--max-old-space-size=4096', '--import', 'tsx', file, ...process.argv.slice(3)],
    {
      env: onSimClock({
        ...env,
        SIM_WEEKS: process.env.SIM_WEEKS,
        NODE_OPTIONS: guard,
        TZ: 'America/Denver',
      }),
      stdio: 'inherit',
    },
  );
  process.exitCode = status ?? 1;
} else {
  console.error(
    'Use: stack.ts up [--no-build] | restart [--build] | play [chapter…] | look who page… | down',
  );
  process.exitCode = 1;
}

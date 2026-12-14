// Keep the user's native UI test connection running independently of a chat/tool session.
import { spawn } from 'node:child_process';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
process.chdir(root);
await mkdir('build', { recursive: true });
const stateFile = 'build/relay-preview-processes.json';
const state = JSON.parse(await readFile(stateFile, 'utf8').catch(() => '{}'));
const alive = pid => { if (!Number.isInteger(pid)) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const config = JSON.parse(await readFile('build/relay-production.private.json', 'utf8'));
async function start(name, args, env, cwd = root) {
  if (alive(state[name])) return;
  const log = await open(`build/relay-preview-${name}.log`, 'a', 0o600);
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', log.fd, log.fd] });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  state[name] = child.pid; child.unref(); await log.close();
}
await start('host', ['--import', 'tsx', 'scripts/relay-smoke.ts', '--preview'], {
  RELAY_SMOKE_SERVER: config.server,
  RELAY_SMOKE_KEY_FILE: resolve('build/relay-production.private.json'),
});
await start('metro', [resolve('node_modules/expo/bin/cli'), 'start', '--port', '8083', '--lan', '--max-workers', '2'], {}, resolve('apps/mobile'));
await writeFile(stateFile, JSON.stringify(state, null, 2));
if (process.argv.includes('--qr') && alive(state.host)) process.kill(state.host, 'SIGUSR1');
console.log('Preview host and Metro remain running. Saved phone pairings survive preview host restarts.');
console.log('Metro: port 8083. Pairing link: build/relay-ui-link.private.json (expires after five minutes).');
console.log('Run npm run relay:preview -- --qr to generate another pairing link.');

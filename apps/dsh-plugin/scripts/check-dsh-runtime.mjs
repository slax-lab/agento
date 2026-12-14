// Run against an extracted npm tarball, never the developer's profile.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const dir = process.argv[2],
  root = join(process.env.HOME, 'Library/Application Support/Agent Connect DSH');
assert.equal(process.env.HOME, join(dir, 'smoke'));
mkdirSync(root, { mode: 0o700, recursive: true });
const localAgents = Object.fromEntries(
  ['codex-local', 'claude'].map((id) => [id, { enabled: false }]),
);
writeFileSync(join(root, 'preferences.json'), JSON.stringify({ localAgents }), { mode: 0o600, flag: 'wx' });
// An upgrade may encounter cached sessions from providers that no longer exist.
const stale = { provider: 'retired', remoteId: 'old', id: 'device' };
writeFileSync(join(root, 'conversations.json'), JSON.stringify({
  devices: [stale],
  sessions: [{ ...stale, id: 'chat', deviceId: stale.id }],
}), { mode: 0o600, flag: 'wx' });
const original = [URL, setTimeout, setInterval, clearTimeout, clearInterval];
const require = createRequire(import.meta.url);
const child = require('node:child_process');
let spawns = 0;
for (const key of ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync']) {
  child[key] = () => {
    spawns++;
    throw Error('Unexpected process ' + key);
  };
}
syncBuiltinESMExports();
const { PluginRuntime } = await import(pathToFileURL(join(dir, 'runtime.mjs')));
const os = require(join(dir, 'system.node'));
assert.ok(JSON.parse(os('{}')).error);
for (const op of ['open', 'poll', 'close']) {
  assert.equal(JSON.parse(os(JSON.stringify({ op }))).error, '不支持的操作');
}
let closed = 0;
const fatal = [];
for (let i = 0; i < 3; i++) {
  const events = [];
  const runtime = new PluginRuntime(
    (name, data) => {
      events.push(name);
      if (name === 'fatal') fatal.push(data.message);
    },
    () => closed++,
  );
  try {
    await runtime.call('boot', { dshPlugin: true });
    const snap = await runtime.call('index');
    assert.deepEqual(snap.sessions, []);
    assert.deepEqual(snap.devices, []);
    await assert.rejects(runtime.call('login', { provider: 'retired' }), /不支持的登录账号/);
    assert.equal((await runtime.call('codexAccounts')).length, 0);
    assert.equal((await runtime.call('phoneState')).qr, undefined);
    assert.equal((await runtime.call('tokenStats')).total, 0);
    await assert.rejects(runtime.call('load', { provider: 'codex' }));
    await delay(80);
    assert.ok(events.includes('dshReady'));
  } finally {
    await runtime.close();
  }
  await assert.rejects(runtime.call('index'));
  assert.deepEqual(original, [URL, setTimeout, setInterval, clearTimeout, clearInterval]);
}
await delay(30);
assert.deepEqual(fatal, []);
assert.equal(closed, 3);
assert.equal(spawns, 0);
assert.deepEqual(
  process.getActiveResourcesInfo().filter((s) => /Timeout|ProcessWrap|ServerWrap|TCPSocket/.test(s)),
  [],
);
console.log('Verified three isolated plugin activations without child processes');

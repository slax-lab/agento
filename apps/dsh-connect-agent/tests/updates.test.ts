import test from 'node:test';
import assert from 'node:assert/strict';
import { checkUpdates, installUpdates } from '../src/updates.mjs';

test('batch updates only install selected compatible stable bundles, recheck versions and replace toagent last', async () => {
  const packages = ['dsh-connect-agent', 'stale', 'a', 'b', 'skip', 'offline'].map((name) => ({
    name,
    installed: true,
    update: 'registry',
    version: '1',
  }));
  const signal = new AbortController().signal;
  const calls: string[] = [];
  const checked: string[] = [];
  const progress: any[] = [];
  let busy = false;
  const manager = {
    async listBundles() {
      return {
        ok: true,
        value: [...packages, { installed: true, update: 'git', name: 'git' }, { name: 'builtin' }],
      };
    },
    async listVersions(name: string) {
      checked.push(name);
      if (name === 'offline') throw Error('network');
      return {
        ok: true,
        value: {
          status: 'listed',
          registry: 'test',
          installed: '1',
          versions: [
            { version: '6', bundle: true, incompatible: {} },
            { version: '5', bundle: true, prerelease: true },
            { version: '4', bundle: true, deprecated: '' },
            { version: '3', bundle: false },
            { version: '2', bundle: true },
          ],
        },
      };
    },
    async updateBundle(name: string, to: string, args: any) {
      assert.equal(busy, false);
      assert.equal(to, '2');
      assert.equal(args.registry, 'test');
      assert.deepEqual(Object.keys(args).sort(), ['registry', 'requestId']);
      busy = true;
      calls.push(name);
      await new Promise((r) => setTimeout(r, 3));
      busy = false;
      if (name === 'a') return { ok: false, error: { message: 'denied' } };
      return { ok: true, value: { step: 'install', to, result: { application: 'restart-required' } } };
    },
  };
  const rows = await checkUpdates(manager, signal);
  assert.equal(checked.length, packages.length);
  assert.equal(rows.find((r: any) => r.name === 'offline')?.error, 'network');
  packages[1]!.version = '7';
  for (const row of rows) if (row.name === 'skip') row.selected = false;
  await installUpdates(manager, rows, signal, (name: string, result: any) => progress.push([name, result]));
  assert.deepEqual(calls, ['a', 'b', 'dsh-connect-agent']);
  assert.deepEqual(
    progress.filter(([, r]) => r.error).map(([n]) => n),
    ['a', 'stale'],
  );
  assert.equal(progress.at(-1)[1].status, '需重启 DSH');
});

test('restoring an interrupted batch checks the installed versions without retrying installs', async () => {
  const { verifyUpdates } = await import('../src/updates.mjs');
  const targets = ['a', 'b', 'c'].map((name) => ({ name, from: '1', to: '2' }));
  const manager = {
    listBundles: async () => ({
      ok: true,
      value: [
        { name: 'a', installed: true, version: '2' },
        { name: 'b', installed: true, version: '1' },
      ],
    }),
  };
  const rows = await verifyUpdates(manager, targets);
  assert.deepEqual(
    rows.map((r: any) => r.status || 'error'),
    ['已安装', 'error', 'error'],
  );
});

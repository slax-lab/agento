import test from 'node:test';
import { renderClient } from './render-client';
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

test('only an update owner receives the toagent detail switch, even with the toolbar hidden', async () => {
  const { client, render } = await renderClient();

  const slots = new Map<string, { key?: string; render: () => unknown }>();
  let grant!: () => Generator<() => void>;
  const scope = {
    remote: { pluginManager: {} },
    remoteAccess: {
      whenAccess(permission: string, register: typeof grant) {
        assert.equal(permission, 'pluginManager/updateBundle');
        grant = register;
      },
    },
    slots: {
      inject: (_name: string, register: () => void) => register(),
      register({ name, key }: { name: string; key?: string }, render: () => unknown) {
        slots.set(name, { key, render });
        return () => slots.delete(name);
      },
    },
  };
  const ctx = { inject: (_services: string[], init: (s: typeof scope) => void) => init(scope) };
  client.apply({
    ...ctx,
    effect: () => {},
    slots: { inject: () => {} },
  });
  assert.equal(slots.size, 0);
  const dispose = [...grant()];
  const settings = slots.get('plugins.bundle.config')!;
  assert.equal(settings.key, 'dsh-connect-agent');
  const page = render(settings.render());
  assert.match(page, /role="switch"/);
  assert.match(page, /aria-label="显示批量更新"/);
  assert.equal(render(slots.get('shell.overlay')!.render()), '');
  for (const release of dispose) release();
  assert.equal(slots.size, 0);
});

test('revoking update access during version checks prevents the entire remaining batch', async () => {
  const controller = new AbortController();
  const rows = ['first', 'second'].map((name) => ({ name, from: '1', to: '2', selected: true }));
  let installs = 0;
  const manager = {
    async listBundles() {
      controller.abort();
      return { ok: true, value: rows.map(({ name }) => ({ name, version: '1', installed: true, update: 'registry' })) };
    },
    async updateBundle() { installs++; },
  };
  await installUpdates(manager, rows, controller.signal, () => {});
  assert.equal(installs, 0);
});

test('board sources, Agent access and the shared Agent directory stay separate even with active plugins', async () => {
  const { client, element, render } = await renderClient();
  const data = {
    settings: {}, status: {}, batchUpdate: true,
    shares: [{ id: 'alpha', bot: {}, config: { account: 'a', enabled: true, name: '共享助理' } }],
  };
  const page = (initial: string) => render(element(client.Settings, { initial, data }));
  const sources = page('');
  for (const source of ['飞书群监控', '个人收件箱', 'GitHub']) assert.ok(sources.includes(source));
  assert.doesNotMatch(sources, /批量更新|插件管理|共享助理|共享 Agent|模型与权限/);
  const access = page('agents');
  for (const section of ['模型与权限', '共享 Agent', '接入指南', '调用记录']) assert.ok(access.includes(section));
  assert.doesNotMatch(access, /数据源|批量更新|插件管理/);
  const shares = page('shares');
  assert.match(shares, /共享助理/);
  assert.match(shares, /添加共享 Agent/);
  assert.doesNotMatch(shares, /数据源|批量更新|插件管理/);
});

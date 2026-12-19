import test from 'node:test';
import assert from 'node:assert/strict';
import { extend, recoverModelSeat } from '../src/service-extension.mjs';
import { reconnect } from '../src/catalog-refresh.mjs';
import { workspaceAccess } from '../src/workspace-access.mjs';
import { RemoteForge } from '../src/forge.mjs';

// Like Cordis, return a different method proxy on each property read.
class Native {
  directoryFor(id: string) { return 'native:' + id; }
}
function service() {
  return new Proxy(new Native(), {
    get(target, key) {
      const v = Reflect.get(target, key);
      return typeof v === 'function' ? new Proxy(v, {}) : v;
    },
  });
}
const ctx = (stop: Function[]) => ({ effect: (start: Function) => stop.push(start()) });

test('hot reload releases Cordis proxies for every generation, including the native draft', () => {
  const d = service();
  for (let i = 0; i < 4; i++) {
    const stop: Function[] = [];
    let active = true;
    extend(ctx(stop), d, 'directoryFor', (read: Function) => (id: string) => {
      assert.equal(active, true);
      return id === 'remote' ? 'remote' : read(id);
    });
    assert.equal(d.directoryFor('remote'), 'remote');
    assert.equal(d.directoryFor('draft'), 'native:draft');
    active = false;
    stop[0]();
    assert.equal(Object.hasOwn(d, 'directoryFor'), false);
    assert.equal(d.directoryFor('remote'), 'native:remote');
  }
});
test('legacy dead session lookup recovers, unrelated errors and a later extension are preserved', () => {
  const d = service(), stop: Function[] = [];
  d.directoryFor = () => { throw Error('cannot get required service "sessions" in inactive context'); };
  extend(ctx(stop), d, 'directoryFor', (read: Function) => (id: string) => read(id));
  assert.equal(d.directoryFor('draft'), 'native:draft');
  stop[0]();
  assert.equal(Object.hasOwn(d, 'directoryFor'), false);
  d.directoryFor = () => { throw Error('missing binding'); };
  extend(ctx(stop), d, 'directoryFor', (read: Function) => (id: string) => read(id));
  assert.throws(() => d.directoryFor('draft'), /missing binding/);
  d.directoryFor = () => 'another owner';
  stop[1]();
  assert.equal(d.directoryFor('draft'), 'another owner');
});
test('only a retired DSH model seat is remounted using the registered component', () => {
  const saved = { component: () => null, inject: () => ({}), locale: 'model', options: {},
    children: { 'conversation.input.model.label': {} } };
  let live = true, renders = 0;
  const slots = {
    entriesOfSlot: () => live ? [saved] : [],
    entries: () => [saved],
    register(args: any, component: Function) {
      assert.equal(args.inject, saved.inject);
      assert.equal(args.name, 'conversation.input.model');
      assert.equal(args.children, undefined);
      component({ available: true });
      live = true;
    },
  };
  const render = (component: unknown, props: any) => {
    assert.equal(component, saved.component);
    assert.equal(props.available, true);
    assert.equal(props.renderSlot('conversation.input.model.label', {}, { fallback: 'Codex' }), 'Codex');
    renders++;
  };
  recoverModelSeat(slots, render);
  assert.equal(renders, 0);
  live = false;
  recoverModelSeat(slots, render);
  recoverModelSeat(slots, render);
  assert.equal(renders, 1);
});
test('connection resets share one read, wait for routes and cancel on unload', async () => {
  const stop: Function[] = [];
  let reset!: () => void, count = 0, refreshed = 0;
  const done = Promise.withResolvers<void>();
  reconnect({ ...ctx(stop), on: (_: string, fn: () => void) => { reset = fn; } },
    async () => { if (++count === 1) throw Error('404'); },
    () => { ++refreshed; done.resolve(); }, [1, 1]);
  reset(); reset(); reset();
  await done.promise;
  assert.equal(count, 2);
  assert.equal(refreshed, 1);
  reset();
  stop[0]();
  await new Promise(resolve => setTimeout(resolve, 12));
  assert.equal(count, 2);
});
test('file uploads and background jobs never grant a local shell for remote sessions', () => {
  for (const provider of ['kimi', 'codex']) {
    const row = { cwd: '/repo' }, remote = { provider, online: true, local: false };
    assert.deepEqual(workspaceAccess(row, remote, true), { terminal: false, files: true });
    assert.deepEqual(workspaceAccess(row, remote, undefined), { terminal: false, files: false });
    assert.equal(workspaceAccess({ cwd: '/' }, remote, true).files, false);
    assert.equal(workspaceAccess(row, { ...remote, online: false }, true).files, false);
    assert.equal(workspaceAccess(row, { ...remote, provider: provider + '-local', local: true }).terminal, true);
  }
});
test('remote Git never invents an upstream, branch PR or empty checkout without wire data', async () => {
  const id = 'agent-connect-fake';
  const row = { id: 'key', provider: 'codex', cwd: '/repo' };
  const source = { rows: new Map([[id, { row }]]), start() {}, call: async () => ({ branch: 'main', remote: 'url', diff: '', sha: '' }) };
  const unit = { loadAll: async () => ({}), close() {} };
  const adapter = new RemoteForge({
    storage: { backend: { get: () => ({ kv: { open: async () => unit } }) } },
    sessions: { prepare: () => assert.fail('must not create a DSH session for a Git projection') }, effect() {},
  }, source);
  const controller = new AbortController();
  const follow = adapter.follow(id, controller.signal);
  const first = await follow.next();
  assert.equal(first.done, false);
  const { value } = first;
  assert.equal(value.checkout.state, 'none');
  assert.equal(value.local, null);
  controller.abort();
  await follow.next();
  source.call = async () => ({ branch: 'main', remote: 'url', diff: '', sha: 'abc' });
  const result = await adapter.read(id, true);
  assert.equal(result.git.sha, 'abc');
  assert.deepEqual(result.urls, []);
  source.call = async () => ({branch:'dev', remote:'',sha:'HEAD',diff:'--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n-old\n+new\n'});
  await adapter.read(id,true);
  const scope={kind:'branch',base:null,commits:null};
  const change=await adapter.call('localDiff',id,[scope]);
  assert.equal(change.base,'HEAD');
  assert.equal(change.files[0].additions,1);
  await assert.rejects(adapter.call('localDiff',id,[{...scope,head:'other'}]));
  await assert.rejects(adapter.call('localText',id,[scope,'unrelated.md']));
  await adapter.close();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../src/gateway.mjs';

type Invocation = { peer: { principal: { kind: string } } };

test('desktop file opening passes native stat arguments through and blocks imported paths on both DSH versions', () => {
  const changes = { summary: () => ({}), diff: () => ({}) };
  const files = { stat: (...args: unknown[]) => args };
  const services = new Map();
  class Controller {}
  const controller = { native: new Controller(), routes: {} };
  apply({
    agentConnect: { changes, files, session: controller, workspace: controller },
    provide: (key: string, value: unknown) => services.set(key, value),
  });
  const signal = new AbortController().signal;
  const proxy = services.get('workspaceFiles');
  assert.equal(services.get('workspaceChanges'), changes);
  for (const [scope, target] of [
    [{ sessionId: 'chat', workspaceRoot: '/project' }, 'a.txt'],
    [{ sessionId: 'chat', roots: [{ host: { kind: 'local' }, rootDir: '/project' }] }, { path: '/project/a.txt' }],
  ] as const) {
    assert.deepEqual(proxy.stat(scope, target, signal), [scope, target, signal]);
    assert.throws(() => proxy.stat({ ...scope, sessionId: 'agent-connect-chat' }, target, signal), /本机路径/);
  }
});

test('DSH guest requests keep their invocation and never join the desktop Agent feed', async () => {
  class Controller {
    constructor(readonly subject = 'owner') {}
    ctx = {
      extend: ({ invocation }: { invocation: Invocation }) => ({
        get: (key: string) => new Controller(key + '/' + invocation.peer.principal.kind),
      }),
    };
    list() { return [this.subject]; }
    async *follow() { yield this.subject; }
  }
  const routes = {
    list: (original: () => string[]) => [...original(), 'agent'],
    async *follow(original: () => AsyncIterable<string>) { yield* original(); yield 'agent'; },
  };
  const services = new Map();
  apply({
    agentConnect: {
      changes: {}, files: {},
      session: { native: new Controller(), routes },
      workspace: { native: new Controller(), routes },
    },
    provide: (key: string, value: unknown) => services.set(key, value),
  });
  function call(key: string, kind: string) {
    const view = Object.create(services.get(key));
    view.ctx = { invocation: { peer: { principal: { kind } } } };
    return view;
  }
  assert.deepEqual(services.get('sessionController').list(), ['owner', 'agent']);
  assert.deepEqual(call('sessionController', 'guest').list(), ['sessionController/guest']);
  assert.deepEqual(call('sessionController', 'owner').list(), ['owner', 'agent']);
  const feed = (kind: string) => Array.fromAsync(call('workspaceController', kind).follow());
  assert.deepEqual(await Promise.all([feed('guest'), feed('owner'), feed('viewer')]), [
    ['workspaceController/guest'], ['owner', 'agent'], ['workspaceController/viewer'],
  ]);
});

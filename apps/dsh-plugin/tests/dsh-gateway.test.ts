import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../src/gateway.mjs';

type Invocation = { peer: { principal: { kind: string } } };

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

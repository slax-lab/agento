import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { nativeProjects } from '../src/native-projects.mjs';

test('native DSH roots belong to the selected blank session, survive resume and expire on workspace change', async () => {
  const events: any = {},
    grants = new Set<string>(),
    sessions = new Map();
  const cwd = await realpath(process.cwd()),
    extra = await realpath('/tmp');
  const agent = { status: 'idle', session: { id: 's', header: { cwd } } };
  let blank = true;
  sessions.set('s', agent);
  const services: any = {
    sessionQuery: { getListMetadata: () => ({ blank }) },
    sandboxPolicy: {
      registerWritableRoot(s: any, path: string) {
        assert.equal(s.id, 's');
        grants.add(path);
        return () => grants.delete(path);
      },
    },
  };
  const store = { loadAll: async () => ({ global: {} }), setGlobal: async () => {}, close: async () => {} };
  const api = nativeProjects({
    get: (name: string) => services[name],
    inject: () => {},
    on: (event: string, fn: any) => (events[event] = fn),
    effect: () => {},
    agents: { list: () => [], get: (id: string) => sessions.get(id) },
    storage: { backend: { get: () => ({ kv: { open: async () => store } }) } },
  });
  await assert.rejects(api.save('unknown', cwd, [extra]));
  await assert.rejects(api.save('s', '/wrong', [extra]));
  await assert.rejects(api.save('s', cwd, ['/']));
  await api.save('s', cwd, [extra]);
  assert.deepEqual([...grants], [extra]);
  blank = false;
  await assert.rejects(api.save('s', cwd, []));
  events['agent/disposed']({ agent });
  assert.equal(grants.size, 0);
  await events['agent/created']({ agent });
  assert.deepEqual([...grants], [extra]);
  events['session/event'](agent.session, { type: 'workspace-root/change' });
  assert.equal(grants.size, 0);
  await events['agent/created']({ agent });
  assert.equal(grants.size, 0);
});

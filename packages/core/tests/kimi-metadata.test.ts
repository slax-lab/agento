import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KimiClient, type Runtime } from '../src/kimi';

const profilePath = '/api/v1/sessions/{session_id}/profile';
function fixture(options: { required?: string[]; id?: string; missing?: boolean; delayed?: () => Promise<void> } = {}) {
  const calls: { url: string; method?: string; body?: string }[] = [];
  const io: Runtime = {
    uuid: () => 'device', load: async () => ({ accessToken: 'test', refreshToken: 'test', expiresAt: Date.now() + 600000, deviceId: 'device' }), save: async () => {},
    socket: () => { throw new Error('Metadata lookup must not open a conversation socket'); },
    request: async (url, request) => {
      calls.push({ url, method: request?.method, body: request?.body });
      if (url.endsWith('/openapi.json')) return { status: 200, text: JSON.stringify({ paths: { [profilePath]: { post: { requestBody: { content: { 'application/json': { schema: { type: 'object', required: options.required } } } } } } } }) };
      assert.ok(url.endsWith('/sessions/s/profile'), 'only the profile metadata endpoint may be called');
      await options.delayed?.();
      return { status: 200, text: JSON.stringify({ code: 0, data: { session: { id: options.id || 's' }, agent: { model: options.missing ? null : ' gateway/claude-opus-5.5 ' } } }) };
    },
  };
  return { client: new KimiClient(io), calls };
}

test('Kimi model lookup uses only empty profile metadata, caches and deduplicates per device', async () => {
  const { client, calls } = fixture(); await client.restore();
  assert.deepEqual(await Promise.all([client.sessionModel('host1', 's'), client.sessionModel('host1', 's')]), ['gateway/claude-opus-5.5', 'gateway/claude-opus-5.5']);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'POST'); assert.equal(calls[1].body, '{}');
  assert.equal(await client.sessionModel('host1', 's'), 'gateway/claude-opus-5.5'); assert.equal(calls.length, 2);
  await client.sessionModel('host2', 's'); assert.equal(calls.length, 4);
  await client.logout(); await client.restore(); await client.sessionModel('host1', 's'); assert.equal(calls.length, 6);
});

test('Kimi does not send profile updates on an incompatible schema or accept a different session', async () => {
  const required = fixture({ required: ['agent_config'] }); await required.client.restore();
  await assert.rejects(required.client.sessionModel('host', 's'), /未提供兼容/); assert.equal(required.calls.length, 1);
  const mismatch = fixture({ id: 'someone-else' }); await mismatch.client.restore();
  await assert.rejects(mismatch.client.sessionModel('host', 's'), /不匹配/);
  const missing = fixture({ missing: true }); await missing.client.restore();
  assert.equal(await missing.client.sessionModel('host', 's'), undefined);
  assert.equal(await missing.client.sessionModel('host', 's'), undefined); assert.equal(missing.calls.length, 2);
});

test('Kimi does not publish or cache an old account metadata response after logout', async () => {
  let release!: () => void, reached!: () => void;
  const entered = new Promise<void>(resolve => { reached = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { client } = fixture({ delayed: async () => { reached(); await gate; } }); await client.restore();
  const result = client.sessionModel('host', 's'); await entered;
  await client.logout(); release(); await assert.rejects(result, /登录状态已改变/);
});

test('Kimi lists archived sessions only on supporting hosts and uses their restore operation', async () => {
  const client = new KimiClient({} as Runtime);
  const calls: string[] = [];
  client.request = async (path: string, body?: unknown) => {
    calls.push(path);
    if (path.endsWith('/openapi.json')) return { paths: {
      '/api/v1/sessions': { get: { parameters: [{ name: 'archived' }] } },
      '/api/v1/sessions/{session_id}:restore': { post: {} },
      '/api/v1/sessions/{session_id}': { get: {} },
    } } as any;
    if (body) { assert.ok(path.endsWith('/sessions/old:restore')); return {} as any; }
    if (path.endsWith('/sessions/old')) return {id:'old',title:'Restored',updated_at:'2025-01-01'} as any;
    assert.match(path, /archived=true&page_size=100&page_token=next%20page/);
    return { items: [{ id: 'old' }], has_more: false } as any;
  };
  assert.equal((await client.archivePage('host', 'next page')).items[0].id, 'old');
  assert.equal((await client.unarchive('host', 'old'))?.title,'Restored');
  assert.equal(calls.length, 4);
  const old = fixture(); await old.client.restore();
  await assert.rejects(old.client.archivePage('host'), /没有提供归档/);
});

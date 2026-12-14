import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient } from '../src/codex';
import { KimiClient } from '../src/kimi';

test('Codex composer sets the requested approval policy without changing sandbox access', async () => {
  const calls: any[] = [];
  const stream: any = { isClosed: false, close() {}, subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string, params: any) => { calls.push({ method, params }); return { data: [] }; } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  await client.send('localhost', 'thread', 'hello', 'message', { permission: 'untrusted', model: 'chosen' });
  const turn = calls.find(c => c.method === 'turn/start').params;
  assert.equal(turn.approvalPolicy, 'untrusted'); assert.equal(turn.model, 'chosen'); assert.equal(turn.sandboxPolicy, undefined); assert.equal(turn.permissions, undefined);
  await client.send('localhost', 'thread', 'inherited', 'message-2');
  assert.equal(calls.at(-1).params.approvalPolicy, undefined); client.suspend();
});
test('Kimi exposes only schema-supported permissions and sends their native prompt field', async () => {
  const calls: any[] = [];
  const client = new KimiClient({ uuid: () => 'key', load: async () => ({ accessToken: 'fixture', refreshToken: 'r', deviceId: 'd', expiresAt: Date.now() + 100000 }), save: async () => {}, socket: () => { throw new Error('unused'); }, request: async (url, options) => {
    calls.push({ url, options });
    const schema = { paths: { '/api/v1/sessions/{session_id}/prompts': { post: { requestBody: { content: { 'application/json': { schema: { properties: { permission_mode: { enum: ['manual', 'yolo'] }, plan_mode: { type: 'boolean' } } } } } } } } } };
    return { status: 200, text: JSON.stringify(url.endsWith('/openapi.json') ? schema : {}) };
  } });
  await client.restore();
  assert.deepEqual((await client.capabilities('d', 's')).permissions?.map(p => p.id), ['manual', 'yolo']);
  await client.send('d', 's', 'hello', 'message', { permission: 'manual', plan: true });
  const body = JSON.parse(calls.at(-1).options.body);
  assert.equal(body.permission_mode, 'manual'); assert.equal(body.plan_mode, true);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { KimiClient } from '../src/kimi';
import { KimiCalls, kimiTool } from '../src/kimi-mcp';

const args = { action: 'targets' };
function fixture() {
  const item = { item_id: 'tool', name: kimiTool, type: 'tool_call', input: args, status: 'running', stage: 'executing' };
  const turn = { turn_id: 't', status: 'running', items: [item] };
  const calls = new KimiCalls(() => ({ turns: [turn] }) as any);
  const start = (key: string, prompt = key) => {
    calls.begin(key, 'dev', key);
    calls.observe(key, { type: 'item.ended', turn_id: 't', item: { type: 'user_message', prompt_ids: [prompt] } });
  };
  const execute = (key: string, extra = {}) => calls.observe(key, {
    type: 'item.updated', turn_id: 't', item_id: 'tool', set: { stage: 'executing' }, ...extra,
  });
  return { calls, start, execute };
}

test('Kimi HTTP may arrive before execution, but cannot claim cached, foreign, replayed or duplicate calls', async () => {
  const { calls, start, execute } = fixture();
  await assert.rejects(calls.claim('dev', args));
  start('lead', 'other');
  execute('lead');
  await assert.rejects(calls.claim('dev', args, 5));
  start('lead');
  execute('lead', { history_replay: true });
  execute('lead', { agent_id: 'child' });
  await assert.rejects(calls.claim('dev', args, 5));
  const pending = calls.claim('dev', args, 500);
  execute('lead');
  assert.equal(await pending, 'lead');
  await assert.rejects(calls.claim('dev', args, 5));
  calls.observe('lead', { type: 'turn.ended', turn: { turn_id: 't' } });
  await assert.rejects(calls.claim('dev', args));
});

test('Kimi host configuration cannot authorize another device, different input or an ambiguous call', async () => {
  const { calls, start, execute } = fixture();
  start('one'); execute('one');
  await assert.rejects(calls.claim('other', args, 5));
  await assert.rejects(calls.claim('dev', { ...args, source: 'one' }, 5));
  start('two'); execute('two');
  await assert.rejects(calls.claim('dev', args, 5));
  calls.end('two');
  assert.equal(await calls.claim('dev', args), 'one');
});

test('Kimi host changes require a verified callback and never replace or remove a foreign MCP', async () => {
  const client = new KimiClient({} as any);
  const server = { name: 'agent-connect', transport: 'http' as const, url: 'http://127.0.0.1:47823/mcp', headers: { Authorization: 'fixture' } };
  let rows: any[] = [], writes = 0;
  const route = '/api/v1/mcp/servers';
  (client as any).request = async (path: string, body: any, _: any, method: string) => {
    if (path.endsWith('openapi.json')) return { paths: { [route]: { get: {}, post: {} }, [route + ':test']: { post: {} },
      [route + '/{name}']: { delete: {} }, '/api/v1/tools': { get: {} } } };
    if (path.endsWith(':test')) return { success: true };
    if (body || method === 'DELETE') {
      writes++;
      rows = body ? [{ name: body.name, source: 'global', mutable: true, config: body }] : [];
    }
    return rows;
  };
  const ok = async () => {};
  await assert.rejects(client.checkMcp('dev', server, 'install', async () => { throw Error('unreachable'); }));
  assert.equal(writes, 0);
  await client.checkMcp('dev', server, 'install', ok);
  await client.checkMcp('dev', server, 'install', ok);
  assert.equal(writes, 1);
  const other = { ...server, headers: { Authorization: 'other' } };
  await assert.rejects(client.checkMcp('dev', other, 'install', ok));
  await assert.rejects(client.checkMcp('dev', other, 'remove', ok));
  assert.equal(writes, 1);
  await client.checkMcp('dev', server, 'remove', ok);
  assert.equal(writes, 2);
  assert.equal(await client.checkMcp('dev', server, 'test', ok), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionId } from '../src/history.mjs';
import { SessionSource } from '../src/host.mjs';
import { runTool } from '../src/studio.mjs';
import { dispatchGroup, taskPlan } from '../src/task-group.mjs';

const device = { id: 'a', name: 'Mac', provider: 'codex', remoteId: 'host', status: 'online', access: 'ready' };
const snapshot = { sessions: [], devices: [device] };
const archived = { deviceId: 'a', provider: 'codex', id: 'key', remoteId: 'thread', title: 'old', cwd: '/test', updatedAt: '2026-01-05' };

test('remote archive filters load on demand, deduplicate pages and retain only authorized offline rows', async () => {
  let calls = 0, fail = false;
  const s = new SessionSource({ emit() {} });
  s.call = async (_method: string, { cursor }: { cursor?: string }) => {
    calls++;
    if (fail) throw Error('offline');
    if (!cursor) return { rows: [archived], cursor: 'next' };
    return { rows: [archived, { ...archived, id: 'second', remoteId: 'other' }, { ...archived, id: 'foreign', deviceId: 'b' }] };
  };
  s.updateIndex(snapshot);
  assert.equal(calls, 0);
  await Promise.all([s.archives.refresh(), s.archives.refresh()]);
  assert.equal(calls, 2);
  assert.equal(s.rows.size, 0);
  assert.deepEqual(s.archives.merge(['native']), ['native', sessionId('key'), sessionId('second')]);
  fail = true;
  await s.archives.refresh();
  s.updateIndex({ sessions: [], devices: [{ ...device, status: 'offline', offlineCache: true }] });
  assert.equal(s.archives.rows.size, 2);
  const online = () => s.archives.rows.get(sessionId('key')).summary.projections.values.agentConnectOrigin.online;
  assert.equal(online(), false);
  s.updateIndex(snapshot);
  assert.equal(online(), true);
  s.updateIndex({ sessions: [], devices: [] });
  assert.equal(s.archives.rows.size, 0);
});

test('local and forwarded archives honor the underlying Agent and isolate identical IDs', async () => {
  const s = new SessionSource({ emit() {} });
  const devices = ['kimi-local', 'codex-local', 'claude', 'opencode', 'qwen-local', 'hermes-local'].flatMap(provider => [
    { ...device, provider, id: provider, remoteId: 'localhost' },
    { ...device, provider: 'relay', id: 'pair:' + provider, hostName: provider, remoteId: 'pair:' + provider },
  ]);
  const requested: string[] = [];
  s.call = async (_: string, {deviceId}: {deviceId:string}) => {
    requested.push(deviceId);
    const target = devices.find(d => d.id === deviceId)!;
    return {rows:[{...archived, id:deviceId + '-old', deviceId, provider:target.provider}]};
  };
  s.updateIndex({devices, sessions:[]});
  await s.archives.refresh();
  assert.equal(s.archives.rows.size, 8);
  assert.equal(requested.length, 8);
  assert.ok(requested.includes('pair:kimi-local'));
  assert.ok(requested.includes('kimi-local'));
  assert.ok(!requested.includes('pair:hermes-local'));
});

test('late archive reads cannot repopulate a revoked device', async () => {
  const s = new SessionSource({ emit() {} });
  let finish!: () => void;
  s.call = () => new Promise(resolve => { finish = () => resolve({ rows: [archived] }); });
  s.updateIndex(snapshot);
  const read = s.archives.refresh();
  s.updateIndex({ sessions: [], devices: [] });
  finish(); await read;
  assert.equal(s.archives.rows.size, 0);
});

const member = { deviceId: 'a', cwd: '/work' };
const plan = { mode: 'cluster', members: [{ ...member, role: 'frontend' }, { ...member, role: 'backend' }], prompt: 'test', requestKey: 'batch' };
test('a native DSH session can launch independent roles, with validation before any dispatch and stable retry keys', async () => {
  const writes: any[] = [];
  const source = { rows: new Map(), index: snapshot, localIds: new Set(['native']), updateIndex() {},
    call: async (name: string, input: any) => {
      if (name === 'index') return snapshot;
      if (name === 'studio' && input.action === 'canLead') return true;
      assert.equal(name, 'approvedDispatch'); writes.push(input);
      if (input.prompt.includes('backend')) throw Error('offline');
      return { conversationId: 'child' };
    } };
  const input = { sessionId: 'native', action: 'dispatchGroup', ...plan };
  await assert.rejects(runTool(source, { ...input, sessionId: 'unknown' }), /来源/);
  await assert.rejects(runTool(source, { ...input, members: [member, { ...member, deviceId: 'offline' }] }), /不在线/);
  assert.equal(writes.length, 0);
  const rows = await runTool(source, input);
  assert.equal(rows[0].target, sessionId('child')); assert.equal(rows[1].error, 'offline');
  assert.equal(writes[0].source, 'native');
  await runTool(source, input);
  assert.deepEqual(writes.map(w => w.requestKey), ['batch.0', 'batch.1', 'batch.0', 'batch.1']);
});
test('a wait job targets one member while background jobs run concurrently with a bound', async () => {
  const devices = [{ id: 'a', online: true }];
  assert.throws(() => taskPlan({ ...plan, mode: 'wait' }, devices));
  assert.equal(taskPlan({ ...plan, mode: 'wait', members: [member] }, devices).length, 1);
  const group = taskPlan({ ...plan, mode: 'background', members: Array(8).fill(member) }, devices);
  let active = 0, peak = 0;
  const results = await dispatchGroup(group, async (job: any) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5)); active--;
    return { conversationId: job.requestKey };
  });
  assert.equal(peak, 4);
  assert.deepEqual(results.map((r: any) => r.target), group.map((m: any) => m.requestKey));
});

test('agent suggestions depend on the current lead, never on MCP support at the receiving project', async () => {
  const source = { rows: new Map([['agent-connect-1', { row: archived }]]),
    index: { devices: [device], sessions: [archived] },
    call: async (method: string, p: any) => {
      assert.equal(method, 'studio');
      assert.equal(p.action, 'canLead');
      return !p.key && !p.deviceId;
    } };
  const read = (sessionId: string, deviceId?: string) => runTool(source, { action: 'agentTargets', sessionId, deviceId });
  assert.deepEqual(await read('native'), [{ agent: 'Codex' }]);
  assert.deepEqual(await read('native', 'unsupported'), []);
  assert.deepEqual(await read('agent-connect-1'), []);
  assert.deepEqual(await read('agent-connect-missing'), []);
  source.index.devices[0] = { ...device, status: 'offline' };
  assert.deepEqual(await read('native'), []);
});

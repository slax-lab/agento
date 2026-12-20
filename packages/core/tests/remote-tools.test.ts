import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteTools, remoteTool } from '../src/remote-tools';
import { CodexClient } from '../src/codex';

function fixture() {
  const devices = ['kimi', 'codex', 'claude', 'deepseek'].map((provider, i) => ({
    provider, id: String(i), name: 'Mac', remoteId: i === 2 ? 'localhost' : String(i), access: 'ready', status: i === 3 ? 'offline' : 'online',
  }));
  const sessions = devices.map(d => ({ deviceId: d.id, cwd: '/repo', title: 'private' }));
  const writes: unknown[] = [];
  let id = 0;
  const tools = new RemoteTools({
    snapshot: () => ({ devices, sessions }) as any, changed() {}, uuid: () => String(++id),
    submit: async (source, args) => { writes.push({ source, args }); return { taskId: 'child' }; },
    wait: async (source, taskId) => ({ source, taskId, summary: 'done' }),
  });
  const args = { deviceId: '0', cwd: '/repo', prompt: 'inspect', model: 'slax/claude-opus-5.5', effort: 'high', requestKey: 'k' };
  return { tools, writes, devices, args, send: () => tools.call('parent', { action: 'create_task', ...args, permission: 'auto' }) };
}

test('a registered remote tool grants no ambient permissions and never forwards arbitrary options', async () => {
  const { tools, writes, send, args } = fixture();
  tools.begin('parent', 'example `@Agent`');
  await assert.rejects(send(), /没有用户/);
  tools.begin('parent', '@Kimi Code inspect');
  assert.deepEqual(await tools.call('parent', { action: 'targets' }), [{ deviceId: '0', name: 'Mac', agent: 'Kimi Code', projects: ['/repo'] }]);
  await assert.rejects(tools.call('parent', { action: 'create_task', ...args, deviceId: '1' }));
  await assert.rejects(tools.call('parent', { action: 'read_conversation' }));
  const pending = send(), frame = tools.pending('parent')[0];
  assert.equal(writes.length, 0);
  assert.match(frame.request.action, /slax\/claude-opus-5.5/);
  assert.throws(() => tools.answer('other', frame.interaction_id!, true));
  tools.answer('parent', frame.interaction_id!, true);
  assert.deepEqual(await pending, { source: 'parent', taskId: 'child', summary: 'done' });
  assert.deepEqual(writes, [{ source: 'parent', args }]);
  assert.throws(() => tools.answer('parent', frame.interaction_id!, true));
  tools.end('parent');
  await assert.rejects(tools.call('parent', { action: 'targets' }));
});

test('denial, interruption and offline devices invalidate pending remote tool calls', async () => {
  const { tools, send, devices, writes } = fixture();
  tools.begin('parent', '@Agent inspect');
  const denied = send();
  tools.answer('parent', tools.pending('parent')[0].interaction_id!, false);
  await assert.rejects(denied);
  const interrupted = send();
  tools.begin('parent', '@Kimi Code inspect again');
  await assert.rejects(interrupted);
  const stale = send();
  devices[0].status = 'offline';
  tools.answer('parent', tools.pending('parent')[0].interaction_id!, true);
  await assert.rejects(stale);
  assert.equal(writes.length, 0);
});

test('Codex registers the tool only on enabled thread/start and responds only to agent_connect', async () => {
  const starts: any[] = [], replies: any[] = [];
  const client = new CodexClient({ uuid: () => 'uuid' } as any);
  let notify!: (m: any) => void;
  const stream = {
    rpc: async (method: string, p: any) => {
      assert.equal(method, 'thread/start'); starts.push(p);
      return { thread: { id: String(starts.length), cwd: '/repo', updatedAt: 1 } };
    },
    subscribe: (fn: any) => { notify = fn; }, subscribeClose() {},
    respond: (id: string, value: unknown) => replies.push({ id, value }),
  };
  (client as any).stream = async () => stream;
  (client as any).observeUsage('device', stream);
  await client.createSession('device', '/repo');
  await client.createSession('device', '/repo', { remoteTools: true });
  assert.equal(starts[0].dynamicTools, undefined);
  assert.deepEqual(starts[1].dynamicTools, [remoteTool]);
  client.onRemoteTool = async (device, thread, args) => ({ device, thread, args });
  for (const tool of ['other', 'agent_connect']) notify({ id: 100, method: 'item/tool/call', params: { tool, threadId: '2', arguments: { action: 'targets' } } });
  await Promise.resolve();
  assert.equal(replies.length, 1);
  assert.equal(replies[0].value.success, true);
  assert.deepEqual(JSON.parse(replies[0].value.contentItems[0].text), { device: 'device', thread: '2', args: { action: 'targets' } });
});

test('named delegation resolves the actual forwarded agent and omits read-only peers', async () => {
  const {devices,tools} = fixture();
  Object.assign(devices[0],{provider:'relay',hostName:'kimi-local'});
  Object.assign(devices[1],{provider:'relay',hostName:'codex-local'});
  tools.begin('parent','@Kimi Code inspect');
  assert.deepEqual(tools.available('parent'),[{agent:'Kimi Code',deviceId:'0',name:'Mac',projects:['/repo']}]);
  Object.assign(devices[0],{browseOnly:true});
  assert.deepEqual(tools.available('parent'),[]);
  tools.begin('parent','@Agent inspect');
  assert.deepEqual(tools.available('parent'),[{agent:'Codex',deviceId:'1',name:'Mac',projects:['/repo']}]);
  tools.end('parent');
});

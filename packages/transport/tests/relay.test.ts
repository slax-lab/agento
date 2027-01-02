import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentHub, type HubAdapter } from '@agento/core/hub';
import type { ChatAgent } from '@agento/core/agent';
import { RelayWorkspace, shareConversations } from '../src/workspace';
import { parsePairingLink, pairingLink, relayServer, RelayTransport, type RelaySocket } from '../src/protocol';
import type { Frame } from '@agento/core/kimi';

function fixture(provider: 'kimi' | 'codex' = 'kimi', cache?: ConstructorParameters<typeof RelayWorkspace>[5], bridge?: ConstructorParameters<typeof RelayWorkspace>[3]) {
  let subscriptions = 0, closed = 0, pages = 0, sent = 0;
  const streams = new Map<string, (frame: Frame) => void>();
  const agent: ChatAgent & HubAdapter = {
    restore: async () => true, devices: async () => ({ devices: [{ device_id: 'mac', alias: 'Mac', status: 'online', pairing: 'paired' }] }),
    sessions: async () => ({ items: ['a', 'b'].map(id => ({ id, title: id, updated_at: '2026-11-27T00:00:00Z', cwd: '/project' })), has_more: false }),
    createSession: async () => ({ id: 'created', title: 'new', updated_at: '2026-11-27T00:00:00Z' }),
    send: async () => { sent++; }, abort: async () => {}, answer: async () => {},
    older: async () => { pages++; return { turns: [{ turn_id: 'old', ordinal: -1, items: [] }], has_more: false }; },
    watch: (_device, session, frame, status) => { subscriptions++; streams.set(session!, frame); status('已连接'); frame({ type: 'turns', session_id: session, agent_id: 'main', turns: [{ turn_id: 'turn', ordinal: 0, items: [{ item_id: session, type: 'assistant_message', text: session }] }], has_more: true }); return () => { closed++; streams.delete(session!); }; },
  };
  shareConversations(agent);
  const events: { peer: string; event: string; data: any }[] = [];
  let workspace: RelayWorkspace;
  const hub = new AgentHub({ [provider]: agent }, snapshot => workspace?.snapshot(snapshot));
  workspace = new RelayWorkspace(hub, () => agent, (peer, event, data) => events.push({ peer, event, data }), bridge, undefined, cache);
  return { agent, hub, workspace, events, streams, counts: () => ({ subscriptions, closed, pages, sent }) };
}

test('Pairing links carry a local secret separate from the ticket and every client uses the fixed relay server', () => {
  const ticket = 'x'.repeat(43);
  assert.equal(relayServer(), 'https://agent-connect-api.lixapi.cn');
  const secret = 'a'.repeat(43);
  const link = pairingLink(ticket, secret);
  assert.deepEqual(parsePairingLink(link), { ticket, secret });
  assert.equal(new URL(link).search.includes(secret), false);
  assert.throws(() => parsePairingLink(link.split('#')[0]), /加密配对/);
  assert.deepEqual(parsePairingLink(`agent-connect://connect?server=${encodeURIComponent('https://agent-connect-api.lixapi.cn')}&ticket=${ticket}#${secret}`), { ticket, secret });
  assert.throws(() => parsePairingLink(`agent-connect://connect?server=${encodeURIComponent('https://evil.example')}&ticket=${ticket}`), /未知服务器/);
  assert.throws(() => parsePairingLink('https://evil.example/connect?ticket=' + ticket));
  assert.throws(() => parsePairingLink('agent-connect://connect?ticket=short'));
});

test('the first live phone snapshot advertises only known attachment support during discovery', async () => {
  for (const provider of ['codex', 'kimi'] as const) {
    const f = fixture(provider);
    Object.assign(f.agent, { capabilities: () => new Promise(() => {}) });
    if (provider === 'codex') Object.assign(f.agent, { attachmentCapabilities: { images: true, files: true, binaryFiles: true } });
    await f.hub.restore(); await f.hub.refresh();
    f.workspace.join('phone');
    await f.workspace.command('phone', 'select', { key: f.hub.snapshot().sessions[0].id });
    const chat = f.events.filter(e => e.event === 'chat' && !e.data.preview).at(-1)!.data;
    assert.equal(chat.capabilities.images, provider === 'codex');
    assert.equal(chat.capabilities.files, provider === 'codex');
    assert.deepEqual(chat.capabilities.models, []);
    f.workspace.leave('phone');
  }
});

test('rewind replaces all paired readers of one conversation together without touching other conversations', async () => {
  const f = fixture();
  await f.hub.restore(); await f.hub.refresh();
  const [a,b] = f.hub.snapshot().sessions;
  for (const peer of ['one', 'two', 'other']) {
    f.workspace.join(peer);
    await f.workspace.command(peer, 'select', { key: peer === 'other' ? b.id : a.id });
  }
  const old = f.streams.get(a.remoteId), other = f.streams.get(b.remoteId);
  const unlock = f.workspace.beginRewind(a.id);
  await assert.rejects(f.workspace.command('one', 'send', { key: a.id, text: 'hi', messageId: '1' }), /撤回/);
  f.workspace.reloadAfterRewind(a.id);
  unlock();
  assert.notEqual(f.streams.get(a.remoteId), old);
  assert.equal(f.streams.get(b.remoteId), other);
  assert.equal(f.counts().closed, 1);
  assert.equal(f.counts().subscriptions, 3);
  await f.workspace.command('two', 'send', { key: a.id, text: 'hi', messageId: '2' });
  for (const peer of ['one','two','other']) f.workspace.leave(peer);
});

test('Kimi archive broadcasts only remove the addressed fork across simultaneous readers', async () => {
  const f = fixture();
  await f.hub.restore(); await f.hub.refresh();
  const [parent, child] = f.hub.snapshot().sessions;
  const fork = f.hub.upsert(f.hub.device(parent.deviceId), {
    id: 'fork', title: 'fork', updated_at: parent.updatedAt, cwd: parent.cwd,
  });
  for (const row of [parent, child, fork]) {
    f.workspace.join(row.id);
    await f.workspace.command(row.id, 'select', { key: row.id });
  }
  // Kimi sends the same device event over every open session socket.
  const session = { id: child.remoteId, title: child.title, cwd: parent.cwd, updated_at: child.updatedAt, archived: true };
  const streams = [...f.streams.values()];
  for (const fire of streams) {
    fire({ type: 'session', change: 'updated', session });
    fire({ type: 'session', change: 'archived', session });
  }
  assert.deepEqual([...f.streams.keys()].sort(), [parent.remoteId, fork.remoteId].sort());
  assert.deepEqual(f.hub.snapshot().sessions.map(r => r.id).sort(), [parent.id, fork.id].sort());
  f.streams.get(fork.remoteId)!({ type: 'session', change: 'deleted', session: {} });
  assert.equal(f.hub.findSession(fork.id), fork);
  for (const row of [parent, child, fork]) f.workspace.leave(row.id);
});

test('Phones select independently, share a desktop subscription and cannot invoke privileged RPC', async () => {
  const f = fixture(); await f.hub.restore(); await f.hub.refresh(); const [a, b] = f.hub.snapshot().sessions;
  const desktop = f.agent.watch('mac', 'a', () => {}, () => {});
  f.workspace.join('phone1'); f.workspace.join('phone2');
  await f.workspace.command('phone1', 'select', { key: a.id }); await f.workspace.command('phone2', 'select', { key: b.id });
  assert.equal(f.counts().subscriptions, 2);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(f.events.filter(e => e.peer === 'phone1' && e.event === 'chat').at(-1)!.data.key, a.id);
  assert.equal(f.events.filter(e => e.peer === 'phone2' && e.event === 'chat').at(-1)!.data.key, b.id);
  await assert.rejects(f.workspace.command('phone1', 'send', { key: b.id, text: 'x', messageId: '1' }), /先打开/);
  for (const method of ['load', 'desktopLogin', 'verify', 'pair', 'saveSettings', 'aiTool', 'processStart', 'relayConfigure']) await assert.rejects(f.workspace.command('phone1', method, {}), /不支持/);
  await f.workspace.command('phone1', 'send', { key: a.id, text: 'hello', messageId: '1' }); assert.equal(f.counts().sent, 1);
  f.workspace.leave('phone1'); assert.equal(f.counts().closed, 0); desktop(); assert.equal(f.counts().closed, 1); f.workspace.leave('phone2');
});

test('Readers share older pages and resolved approvals without resetting history or duplicating provider writes', async () => {
  const f = fixture(); await f.hub.restore(); await f.hub.refresh(); const a = f.hub.snapshot().sessions[0];
  const desktopFrames: Frame[] = [], stop = f.agent.watch('mac', 'a', v => desktopFrames.push(v), () => {});
  f.workspace.join('one'); f.workspace.join('two'); await f.workspace.command('one', 'select', { key: a.id }); await f.workspace.command('two', 'select', { key: a.id });
  f.streams.get('a')!({ type: 'interaction', session_id: 'a', status: 'pending', kind: 'approval', interaction_id: 'approval', request: {} });
  await f.workspace.command('one', 'answer', { key: a.id, interaction: 'approval', body: { decision: 'approved' } });
  assert.ok(desktopFrames.some(v => v.type === 'interaction' && v.status === 'resolved'));
  await assert.rejects(f.workspace.command('two', 'answer', { key: a.id, interaction: 'approval', body: { decision: 'approved' } }), /失效/);
  await Promise.all([f.workspace.command('one', 'older', { key: a.id }), f.workspace.command('two', 'older', { key: a.id }), f.agent.older('mac', 'a', 'main', 0)]);
  assert.equal(f.counts().pages, 1); assert.equal(f.counts().subscriptions, 1);
  f.workspace.leave('one'); f.workspace.leave('two'); stop();
});

test('phone and desktop answers share a single write per Codex prompt, with retries on failure', async () => {
  const f = fixture('codex');
  await f.hub.restore(); await f.hub.refresh();
  const key = f.hub.snapshot().sessions[0].id;
  const cmd = (peer: string, body: any) => f.workspace.command(peer, 'answer', { key, interaction: 'async:call', body });
  for (const peer of ['one', 'two']) {
    f.workspace.join(peer); await f.workspace.command(peer, 'select', { key });
  }
  const turn = { turn_id: 't', status: 'running', ordinal: 0, items: [
    { type: 'assistant_message', item_id: 'call', delivery: 'async', questions: [{ title: '选哪个', options: ['甲', '乙'] }] },
  ] };
  const frame = { type: 'turns', session_id: 'a', agent_id: 'main', turns: [turn] };
  f.streams.get('a')!(frame);
  await new Promise(resolve => setTimeout(resolve, 80));
  const latest = (peer: string) => f.events.filter(e => e.peer === peer && e.event === 'chat').at(-1)!.data.conversation;
  const q = latest('two').interactions[0].request.questions[0];
  const answer = (option_id: string) => ({ answers: { [q.id]: { kind: 'single', option_id } } });
  assert.deepEqual(q.options.map((o: any) => o.id), ['甲', '乙']);
  f.agent.steer = async () => { throw Error('连接失败'); };
  await assert.rejects(cmd('one', answer('丙')), /选项/);
  await assert.rejects(cmd('one', answer('甲')), /连接失败/);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  f.agent.steer = async (device, id, text) => { assert.equal(device, 'mac'); assert.equal(id, 'a'); calls.push(text); await wait; };
  const writing = cmd('one', answer('甲'));
  await assert.rejects(cmd('two', answer('乙')), /正在提交/);
  await assert.rejects(f.workspace.interactions.submit(key, 'async:call', true, async () => {}), /正在提交/);
  release(); await writing;
  assert.equal(calls.length, 1);
  assert.match(calls[0], /"question":"选哪个","answer":"甲"/);
  assert.equal(f.workspace.interactions.pending(key, turn).length, 0);
  for (const peer of ['one', 'two']) assert.equal(latest(peer).interactions.length, 0);
  await assert.rejects(cmd('two', answer('乙')), /失效/);
  assert.equal(f.workspace.interactions.pending('another-session', turn).length, 1);
  f.workspace.leave('one'); f.workspace.leave('two');
});

test('a late phone reader keeps overlapping child task IDs, their owners and completed results', async () => {
  const f = fixture(); await f.hub.restore(); await f.hub.refresh();
  const key = f.hub.snapshot().sessions[0].id;
  const stop = f.agent.watch('mac', 'a', () => {}, () => {});
  for (const owner of ['main', 'child', 'done']) f.streams.get('a')!({
    type: 'task', session_id: 'a', agent_id: owner, task_id: '1', status: owner === 'done' ? 'ended' : 'running', result_summary: owner,
  });
  f.workspace.join('phone'); await f.workspace.command('phone', 'select', { key });
  await new Promise(resolve => setTimeout(resolve, 80));
  const c = f.events.filter(e => e.event === 'chat').at(-1)!.data.conversation;
  assert.deepEqual(c.tasks.map((t: any) => t.agent_id), ['main', 'child']);
  assert.equal(c.endedTasks[0].result_summary, 'done');
  f.workspace.leave('phone'); stop();
});

test('transient Codex discovery loss preserves a read-only chat and auto-recovers without pairing', async () => {
  const f = fixture('codex'); await f.hub.restore(); await f.hub.refresh();
  const key = f.hub.snapshot().sessions[0].id;
  const latest = (peer: string) => f.events.filter(e => e.peer === peer && e.event === 'chat').at(-1)!.data;
  f.workspace.join('first'); await f.workspace.command('first', 'select', { key });
  const online = f.agent.devices;
  f.agent.devices = async () => ({ devices: [{ device_id: 'mac', alias: 'Mac', status: 'offline', pairing: 'unknown', checkFailed: true }] });
  await f.hub.refresh(true);
  assert.equal(latest('first').key, key);
  assert.equal(latest('first').conversation.turns[0].items[0].text, 'a');
  assert.equal(latest('first').status, '正在核实设备状态');
  await assert.rejects(f.workspace.command('first', 'send', { key, messageId: 's', text: 'test' }), /尚未连接/);
  f.workspace.join('second'); await f.workspace.command('second', 'select', { key });
  assert.equal(latest('second').status, '正在核实设备状态');
  f.agent.devices = online; await f.hub.refresh(true);
  await new Promise(resolve => setTimeout(resolve, 80));
  for (const peer of ['first', 'second']) assert.equal(latest(peer).status, '已连接');
  assert.equal(f.counts().sent, 0);
  assert.equal(f.counts().subscriptions, 2);
  f.workspace.leave('first'); f.workspace.leave('second');
});

test('Removing an account terminates phone subscriptions and prevents further sends', async () => {
  const f = fixture(); await f.hub.restore(); await f.hub.refresh(); const a = f.hub.snapshot().sessions[0]; f.workspace.join('phone'); await f.workspace.command('phone', 'select', { key: a.id });
  f.hub.forget('kimi'); assert.equal(f.counts().closed, 1); await assert.rejects(f.workspace.command('phone', 'send', { key: a.id, text: 'x', messageId: 'id' }));
  f.workspace.leave('phone'); await assert.rejects(f.workspace.command('phone', 'snapshot', {}), /失效/);
});

test('A lost transport rejects pending writes and does not silently replay them', async () => {
  const sent: string[] = [];
  const socket: RelaySocket = { onopen: null, onmessage: null, onclose: null, onerror: null, send: value => { sent.push(value); }, close: () => {} };
  const transport = new RelayTransport({ server: 'https://relay.example.com', auth: { role: 'mobile' }, socket: () => socket, message: () => {}, status: () => {}, unauthorized: () => {} });
  transport.start(); socket.onopen!(); socket.onmessage!({ data: '{"type":"ready"}' });
  const write = transport.request('send', { text: 'never replay' }); socket.onclose!();
  await assert.rejects(write, /结果可能尚未返回/); transport.stop();
  assert.equal(sent.filter(s => JSON.parse(s).method === 'send').length, 1);
});

test('a slow Agent never blocks the Mac cache, sends blank resets or enables preview actions', async () => {
  const old = { turn_id: 't', ordinal: 0, status: 'running', items: [{ item_id: 'a', type: 'assistant_message', text: 'warm' }] };
  const saved: string[] = [];
  const f = fixture('codex', { read: async () => ({ turns: [old], model: 'saved', effort: 'medium' }), save: (_, { conversation }) => saved.push(conversation.turns[0].items[0].text!) });
  await f.hub.restore(); await f.hub.refresh();
  const key = f.hub.snapshot().sessions[0].id;
  let deliver!: (frame: Frame) => void;
  f.agent.watch = (_d, _s, frame, status) => { deliver = frame; status('已连接'); return () => {}; };
  f.workspace.join('phone');
  assert.equal(await f.workspace.command('phone', 'sync', { initial: true }), null);
  await f.workspace.command('phone', 'select', { key, selection: 7 });
  await new Promise(resolve => setTimeout(resolve, 0));
  const events = () => f.events.filter(e => e.event === 'chat.patch').map(e => e.data);
  assert.equal(events().length, 1);
  const first = events()[0];
  assert.equal(first.selection, 7);
  assert.equal(first.preview, true);
  assert.equal(first.status, '正在同步');
  assert.equal(first.patch.reset.turns[0].items[0].text, 'warm');
  assert.equal(first.patch.reset.model, 'saved');
  assert.equal(first.patch.reset.effort, 'medium');
  assert.deepEqual(first.patch.reset.interactions, []);
  await assert.rejects(f.workspace.command('phone', 'send', { key, messageId: 'id', text: 'x' }), /尚未连接/);
  deliver({ type: 'turns', session_id: 'a', agent_id: 'main', turns: [{ ...old, status: 'ended', items: [{ ...old.items[0], text: 'warm, updated' }] }] });
  assert.equal(events().at(-1).status, '已连接');
  assert.equal(events().at(-1).preview, false);
  assert.equal(events().at(-1).patch.turns[0].append[0][2], ', updated');
  assert.deepEqual(saved, ['warm, updated']);
  assert.equal(f.counts().sent, 0);
  f.workspace.leave('phone');
});

test('a late Mac cache read cannot overwrite live history or leak across rapid selections', async () => {
  const pending = new Map<string, (v:any) => void>();
  const f = fixture('kimi', { read: key => new Promise(resolve => pending.set(key, resolve)), save() {} });
  await f.hub.restore(); await f.hub.refresh();
  const [a,b] = f.hub.snapshot().sessions;
  f.workspace.join('phone');
  for (const row of [a,b]) await f.workspace.command('phone', 'select', { key:row.id });
  for (const resolve of pending.values()) resolve({ turns: [{ turn_id: 'turn', ordinal: 0, items: [{ item_id: 'x', type: 'assistant_message', text: 'wrong' }] }] });
  await new Promise(resolve => setTimeout(resolve, 60));
  const values = f.events.filter(e => e.event === 'chat').map(e => e.data.conversation.turns[0]?.items[0].text);
  assert.deepEqual(values,['a','b']);
  f.workspace.leave('phone');
});

test('a phone joining an open desktop conversation receives the live model before the first history frame', async () => {
  const f = fixture('codex');
  await f.hub.restore(); await f.hub.refresh();
  const row = f.hub.snapshot().sessions[0];
  const stop = f.agent.watch('mac', row.remoteId, () => {}, () => {});
  f.streams.get(row.remoteId)!({ type: 'model', agent_id: 'main', session_id: row.remoteId, model: 'chosen', effort: 'high' });
  f.workspace.join('phone');
  await f.workspace.command('phone', 'select', { key: row.id });
  const live = f.events.find(e => e.event === 'chat' && !e.data.preview)?.data.conversation;
  assert.equal(live.model, 'chosen');
  assert.equal(live.effort, 'high');
  assert.equal(f.counts().subscriptions, 1);
  assert.equal(f.counts().sent, 0);
  f.workspace.leave('phone'); stop();
});

test('phone-only completions and manual receipts propagate to every reader with their original version', async () => {
  const calls: any[] = [];
  const f = fixture('codex', undefined, async (method, params) => { calls.push([method, params]); });
  await f.hub.restore(); await f.hub.refresh();
  const row = f.hub.snapshot().sessions[0], key = row.id;
  f.workspace.join('one'); f.workspace.join('two');
  await f.workspace.command('one', 'select', { key });
  f.streams.get(row.remoteId)!({ type: 'turn.ended', session_id: row.remoteId, agent_id: 'main',
    turn: { turn_id: 'turn', items: [], status: 'ended', ordinal: 0, outcome: 'completed' } });
  const readVersion = f.hub.session(key).readVersion;
  assert.equal(readVersion, 1);
  const other = () => f.events.filter(e => e.peer === 'two' && e.event === 'snapshot').at(-1)?.data.sessions.find((s: any) => s.id === key);
  assert.equal(other().unread, true);
  await f.workspace.command('two', 'readState', { key, read: true, readVersion });
  assert.deepEqual(calls, [['readState', { key, read: true, readVersion }]]);
  await assert.rejects(f.workspace.command('two', 'readState', { key, readVersion: -1 }), /版本/);
  f.hub.setRead(key, true);
  assert.equal(other().unread, false);
  f.workspace.leave('one'); f.workspace.leave('two');
});

for (const provider of ['codex', 'kimi'] as const) {
  test(provider + ' phone can reply on the live chat while discovery times out, without enabling other devices', async () => {
    const f = fixture(provider);
    await f.hub.restore(); await f.hub.refresh();
    const { id: key, remoteId } = f.hub.snapshot().sessions[0];
    f.workspace.join('phone');
    await f.workspace.command('phone', 'select', { key });
    f.agent.canReadOffline = () => true;
    f.agent.devices = async () => { throw new Error('network timeout'); };
    await f.hub.refresh();
    assert.equal(f.agent.hasLiveConnection?.('mac'), true);
    assert.equal(f.agent.hasLiveConnection?.('other'), false);
    f.streams.get(remoteId)?.({ type: 'item.started', session_id: remoteId, turn_id: 'turn', item: { item_id: 'reply', type: 'assistant_message', text: 'ready' } });
    const d = f.hub.snapshot().devices[0];
    assert.deepEqual([d.status, d.access], ['online', 'ready']);
    await f.workspace.command('phone', 'send', { key, messageId: 'reply', text: 'ack' });
    assert.equal(f.counts().sent, 1);
    f.workspace.leave('phone');
    assert.equal(f.agent.hasLiveConnection?.('mac'), false);
  });
}

test('a fresh Kimi chat message clears stale offline state, a history replay does not', async () => {
  const f = fixture('kimi');
  await f.hub.restore(); await f.hub.refresh();
  const { id: key, deviceId, remoteId } = f.hub.snapshot().sessions[0];
  f.workspace.join('phone');
  await f.workspace.command('phone', 'select', { key });
  f.agent.devices = async () => ({ devices: [{ device_id: 'mac', alias: 'Mac', status: 'offline' }] });
  await f.hub.refresh();
  const notify = f.streams.get(remoteId)!;
  const message = { type: 'item.started', session_id: remoteId, turn_id: 'turn', item: { item_id: 'n', type: 'assistant_message', text: 'hello' } };
  notify({ ...message, history_replay: true });
  assert.equal(f.hub.online(deviceId), false);
  notify(message);
  assert.equal(f.hub.online(deviceId), true);
  await f.workspace.command('phone', 'send', { key, messageId: 'now', text: 'ok' });
  assert.equal(f.counts().sent, 1);
  f.workspace.leave('phone');
});

test('phone project selection rejects duplicate roots before forwarding a named project set', async () => {
  const sent:any[] = [];
  const {workspace, hub} = fixture('kimi',undefined,async (method,params) => {
    sent.push({method,params});
  });
  await hub.restore();
  await hub.refresh();
  workspace.join('phone');
  const deviceId=hub.snapshot().devices[0].id;
  const create=(additionalDirs:string[])=>workspace.command('phone','create',{
    deviceId,cwd:'/project',additionalDirs,workspaceName:' Project set '
  });
  await assert.rejects(create(['/project/']));
  await assert.rejects(create(['relative']));
  await assert.rejects(create(['/']));
  await create(['/second','/third/']);
  assert.equal(sent.length,1);
  assert.equal(sent[0].method,'create');
  assert.deepEqual(sent[0].params.additionalDirs,['/second','/third']);
  assert.equal(sent[0].params.workspaceName,'Project set');
  assert.equal(sent[0].params.deviceId,deviceId);
  workspace.leave('phone');
});

test('a phone-created chat requests its native title once, only after an accepted send, preserving a manual rename',async t=>{
 const {agent,hub,workspace,streams}=fixture('kimi');
 await hub.restore(); await hub.refresh();
 workspace.join('phone');
 t.after(()=>workspace.leave('phone'));
 const calls:string[]=[];
 let finish!:(v:string)=>void;
 agent.initialTitle=async(device,session)=>{
  calls.push(device+'/'+session);
  return new Promise<string>(resolve=>{finish=resolve});
 };
 const deviceId=hub.snapshot().devices[0].id;
 const row=await workspace.command('phone','create',{deviceId,cwd:'/project'});
 const key=row.id;
 await workspace.command('phone','select',{key});
 const send=()=>workspace.command('phone','send',{key,messageId:'id',text:'test'});
 const original=agent.send;
 agent.send=async()=>{throw Error('offline')};
 await assert.rejects(send(),/offline/);
 assert.deepEqual(calls,[]);
 agent.send=original;
 await send(); await send();
 assert.deepEqual(calls,['mac/created']);
 hub.setTitle(key,'手动命名');
 finish('迟到的自动标题');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(hub.session(key).title,'手动命名');
 streams.get('created')!({type:'session.title',session_id:'created',title:'来自主机的新标题'});
 assert.equal(hub.session(key).title,'来自主机的新标题');
 streams.get('created')!({type:'session.title',session_id:'created',title:'旧标题',history_replay:true});
 assert.equal(hub.session(key).title,'来自主机的新标题');
});

test('second reader restores all plans, file changes, model and active write lock; desktop owns mobile sends', async () => {
  const calls: any[] = [];
  const f = fixture('codex', undefined, async (method, args) => calls.push({ method, args }));
  const caps = { images: true, files: false, skills: [], modes: [], models: [{ id:'live', name:'Live' }], goal:true, plan:true };
  let resolve!: (v:any)=>void;
  f.agent.capabilities = () => new Promise(done => { resolve = done; });
  f.agent.controls = async () => caps;
  f.agent.canRevert = () => false;
  await f.hub.restore(); await f.hub.refresh();
  const { id:key, remoteId:session_id } = f.hub.snapshot().sessions[0];
  const select = async (id:string) => {
    f.workspace.join(id);
    await f.workspace.command(id,'select',{key});
  };
  await select('first');
  const emit = (frame:any) => f.streams.get(session_id)!({session_id,...frame});
  emit({type:'turns', agent_id:'main', turns:['t1','t2'].map((turn_id, ordinal)=>({turn_id,ordinal,items:[]}))});
  for (const turn_id of ['t1','t2']) emit({type:'plan', turn_id, entries:[{step:turn_id,status:'pending'}]});
  emit({ type:'turn.diff', turn_id:'t1', diff:'change' });
  emit({ type:'read_only', reason:'other writer' });
  emit({ type:'capabilities', capabilities:caps });
  await select('second');
  resolve({ ...caps, models:[], goal:false });
  await new Promise(done => setTimeout(done, 65));
  const data = f.events.filter(e => e.peer==='second' && e.event==='chat').at(-1)!.data;
  assert.deepEqual(Object.keys(data.conversation.plans), ['t1','t2']);
  assert.deepEqual(data.conversation.diffs, {t1:'change'});
  assert.equal(data.capabilities.goal,true);
  assert.equal(data.capabilities.rollback,false);
  assert.equal(data.capabilities.models[0].id,'live');
  const send = () => f.workspace.command('second','send',{key, text:'ok', messageId:'once',
    options:{model:'live',goal:'task',workspaceRoots:['/bad']},delegated:true});
  await assert.rejects(send(),/other writer/);
  emit({type:'read_only',reason:''});
  await send();
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,'send');
  assert.deepEqual(calls[0].args.options,{model:'live',goal:'task'});
  assert.equal(calls[0].args.delegated,undefined);
  f.workspace.leave('first'); f.workspace.leave('second');
});

test('phone steers with uploaded images and only requests scoped review or workspace actions', async () => {
  const calls: any[] = [];
  const f = fixture('codex',undefined,async(method,args)=>{calls.push({method,args});});
  f.agent.steer = async()=>{};
  await f.hub.restore(); await f.hub.refresh();
  const [row,other] = f.hub.snapshot().sessions, key = row.id;
  const call = (method:string,params:any={})=>f.workspace.command('phone',method,{key,...params});
  f.workspace.join('phone');
  await call('select');
  const caps = {models:[],skills:[],modes:[],images:true,files:false,goal:false,plan:false,steer:true,
    compact:true,review:true,workspaceDiff:true};
  f.streams.get(row.remoteId)!({type:'capabilities',session_id:row.remoteId,capabilities:caps});
  await call('attachment',{id:'a',offset:0,total:4,chunk:'eA==',size:1,name:'x.png',mime:'image/png',field:'data'});
  const steer = {text:'',messageId:'M',attachmentIds:['a']};
  await assert.rejects(call('steer',{...steer,options:{permission:'full'}}));
  await call('steer',steer);
  assert.equal(calls[0].args.options.attachments[0].data,'eA==');
  await assert.rejects(call('steer',steer),/传输完成/);
  await assert.rejects(call('workspaceDiff',{key:other.id}));
  await call('workspaceDiff',{refresh:true,forge:true});
  await call('review',{target:{type:'custom',instructions:'not allowed'}});
  await call('compact');
  assert.deepEqual(calls.slice(1),[
    {method:'workspaceDiff',args:{key,refresh:true}},
    {method:'review',args:{key,target:{type:'uncommittedChanges'}}},
    {method:'compact',args:{key}},
  ]);
  f.streams.get(row.remoteId)!({type:'read_only',session_id:row.remoteId,reason:'locked'});
  await assert.rejects(call('review'));
  await assert.rejects(call('compact'));
  f.workspace.leave('phone');
});

test('a failed workspace restore cannot stop another reader or publish writable controls', async () => {
  const f = fixture();
  await f.hub.restore(); await f.hub.refresh();
  const [a,b] = f.hub.snapshot().sessions;
  const latest = new Map<string, any>();
  const w = new RelayWorkspace(f.hub, () => f.agent, (peer, event, data) => {
    if (event === 'chat') latest.set(peer,data);
  }, undefined, undefined, undefined, key => {
    if (key === a.id) throw Error('工作区已变化');
  });
  for (const [peer,key] of [['a',a.id],['b',b.id]]) {
    w.join(peer);
    await w.command(peer,'select',{key});
  }
  w.snapshot(f.hub.snapshot());
  assert.equal(latest.get('a').status,'工作区已变化');
  assert.equal(latest.get('a').preview,true);
  assert.equal(latest.get('b').status,'已连接');
  await assert.rejects(w.command('a','send',{key:a.id,text:'no',messageId:'no'}),/尚未连接/);
  w.leave('a'); w.leave('b');
});

test('phone readers can inspect child turns and pause a schedule without supplying raw host commands',async()=>{
 const f=fixture('kimi',undefined,async(method,p)=>({method,p}));
 await f.hub.restore();await f.hub.refresh();f.workspace.join('p');
 const key=f.hub.snapshot().sessions[0].id;
 const call=(method:string,p:any)=>f.workspace.command('p',method,p);
 assert.deepEqual((await call('sessionTools',{key,op:'child',child:'a',action:'delete',cursor:3})).p,{key,action:'child',child:'a',cursor:3});
 assert.deepEqual((await call('schedules',{action:'editSchedule',id:'x',active:false,confirm:'x',expectedUpdatedAt:null,patch:{prompt:'unexpected'}})).p.patch,{active:false});
 await assert.rejects(call('sessionTools',{key,op:'oauth'}));
 await assert.rejects(call('schedules',{action:'runSchedule',id:'x'}));
 f.workspace.leave('p');
});

test('a forwarded viewer joining an open Codex thread gets status before cached tools without opening another writer', () => {
  const f = fixture('codex');
  const stop = f.agent.watch('mac', 'a', () => {}, () => {});
  f.streams.get('a')!({ type:'turns', session_id:'a', provider:'codex', agent_id:'main', turns:[
    { turn_id:'turn', ordinal:0, status:'running', items:[{ type:'user_message', item_id:'u', text:'go' }, { type:'tool_call', item_id:'t', output:'x'.repeat(80000) }] },
  ] });
  const pages: Frame[] = [];
  const leave = f.agent.watch('mac', 'a', frame => { if (frame.type === 'turns') pages.push(frame); }, () => {}, true);
  assert.equal(pages[0].turns[0].status, 'running');
  assert.ok(JSON.stringify(pages[0]).length < 1024);
  assert.equal(pages[1].turns[0].items.find((i:any) => i.item_id === 't').output.length, 80000);
  assert.equal(f.counts().subscriptions, 1);
  leave();
  stop();
});

test('forwarded steering can distinguish a rejected turn from a lost acknowledgement', async t => {
  let id = '';
  const socket: RelaySocket = { onopen: null, onmessage: null, onclose: null, onerror: null, send: raw => { id = JSON.parse(raw).id; }, close() {} };
  const transport = new RelayTransport({ server: 'https://relay.example.com', auth: { role: 'mobile' }, socket: () => socket, message() {}, status() {}, unauthorized() {} });
  t.after(() => transport.stop());
  transport.start();
  socket.onopen!();
  socket.onmessage!({ data: '{"type":"ready"}' });
  for (const [method, code] of [['steer', 'turn-inactive'], ['steer', 'timeout'], ['send', 'turn-inactive']]) {
    const pending = transport.request(method);
    socket.onmessage!({ data: JSON.stringify({ type: 'response', id, error: 'turn-inactive', code }) });
    await assert.rejects(pending, (e: any) => e.code === (method === 'steer' && code === 'turn-inactive' ? code : undefined));
  }
});

test('a huge conversation reaches the phone in relay-sized windows and older turns page from the Mac first', async () => {
  const f = fixture('kimi');
  await f.hub.restore(); await f.hub.refresh();
  const key = f.hub.snapshot().sessions[0].id;
  const big = 'x'.repeat(190_000);
  const turns = Array.from({ length: 80 }, (_, n) => ({ turn_id: 't' + n, ordinal: n, status: 'ended', items: [
    { item_id: 'u' + n, type: 'user_message', text: 'q' + n },
    { item_id: 'o' + n, type: 'tool_call', status: 'ended', output: big },
  ] }));
  turns.push({ turn_id: 'huge', ordinal: 80, status: 'ended', items: [{ item_id: 'h', type: 'tool_call', status: 'ended', output: 'y'.repeat(3_000_000) }] });
  f.agent.watch = (_d, session, frame, status) => { status('已连接'); frame({ type: 'turns', session_id: session, agent_id: 'main', turns, has_more: false }); return () => {}; };
  f.workspace.join('phone');
  await f.workspace.command('phone', 'sync', { initial: true });
  await f.workspace.command('phone', 'select', { key });
  await new Promise(resolve => setTimeout(resolve, 0));
  const reset = f.events.filter(e => e.event === 'chat.patch' && e.data.patch?.reset && !e.data.preview).at(-1)!.data.patch.reset;
  assert.ok(JSON.stringify(reset).length < 5 * 1024 * 1024, 'first window fits one relay message');
  assert.equal(reset.hasMore, true);
  assert.ok(reset.turns.length > 1 && reset.turns.length < turns.length);
  const last = reset.turns.at(-1).items[0].output;
  assert.ok(last.length < 250_000 && last.endsWith('完整内容请在电脑上查看）'), 'one oversized output is clipped');
  const firstShown = reset.turns[0].ordinal;
  let pages = 0;
  f.agent.older = async () => { pages++; return { turns: [], has_more: false }; };
  await f.workspace.command('phone', 'older', { key });
  const patches = f.events.filter(e => e.event === 'chat.patch').map(e => e.data.patch);
  const order = patches.at(-1).order as string[];
  assert.ok(order[0] !== 't' + firstShown && order.length > reset.turns.length, 'older adds turns held by the Mac');
  assert.equal(pages, 0, 'no provider request while the Mac still holds older turns');
  f.workspace.leave('phone');
});

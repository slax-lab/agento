import { SealedChannel } from '@agento/transport/sealed';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecentChats, previewTurns } from '@agento/transport/preview';
import { RelayMobile, type MobileState } from '@agento/transport/mobile';
import { forwardingRows, displayGroups, toggleGroup, fileReference, previewImageType, activitySummary, agentBrand, agentName, deviceName, sessionSections, transcriptRows, toolInput, markdownBlocks, promptText, userBubble, userMessage } from '../src/mobile/presentation';
import { emptyConversation, type Conversation } from '@agento/core/kimi';
import { ChatSync, SnapshotSync } from '@agento/transport/sync';
import type { RelaySocket } from '@agento/transport/protocol';
import type { HubSnapshot } from '@agento/core/hub';
const snapshot = (ids = ['a','b']): HubSnapshot => ({ accounts: [], devices: [], sessions: ids.map(id => ({ id, title: id, remoteId: id, provider: 'kimi', deviceId: id, cwd: '/project', updatedAt: '2026-11-28T00:00:00Z', isRunning: false, needsAttention: false, cached: false, preview: '' })), hasMore: false, refreshing: false });
const chat = (text: string) => ({ ...emptyConversation(), turns: [{ turn_id: 't', ordinal: 0, items: [{ item_id: 'm', type: 'assistant_message', text }] }] });
function fixture() {
  let state: MobileState, revoked = false; const sent: any[] = [];
  const pair = { server: 'https://relay.example', hostId: 'h', deviceId: 'p', token: 't', hostName: 'Mac', secret: 'a'.repeat(43) };
  const nonce = 'n'.repeat(43);
  let remote: SealedChannel;
  const socket: RelaySocket = { send: data => {
    const m = JSON.parse(data);
    if (m.id === 'hello') {
      remote = new SealedChannel(pair, m.params.nonce, nonce, true);
      wire({ type: 'event', event: 'ac2', data: { nonce, box: remote.seal({ type: 'welcome' }) } });
    } else if (m.id === 'data') sent.push(remote.open(m.params));
  }, close() {}, onclose: null, onopen: null, onmessage: null, onerror: null };
  const client = new RelayMobile(pair, () => socket, value => state = value, () => revoked = true, () => 'c'.repeat(43));
  const wire = (data: any) => socket.onmessage!({ data: JSON.stringify(data) });
  const frame = (data: any) => wire(['response', 'event'].includes(data.type) ? { type: 'event', event: 'ac2', data: remote.seal(data) } : data);
  const reply = (method: string, result: any = null, error?: string) => { const call = sent.filter(v => v.method === method).at(-1); assert.ok(call); frame({ type: 'response', id: call.id, result, error }); };
  client.start(); socket.onopen!(); frame({ type: 'ready', online: true });
  return { client, sent, frame, reply, state: () => state!, revoked: () => revoked };
}
test('mobile file links handle escaped Unicode, percent signs, and Codex images without MIME types', () => {
  assert.equal(fileReference('sandbox:/project/%E7%A4%BA%E4%BE%8B%20A.png#L8'), 'sandbox:/project/示例 A.png#L8');
  assert.equal(fileReference('100% done.md'), '100% done.md');
  assert.equal(previewImageType('/project/示例 A.PNG'), 'image/png');
  assert.equal(previewImageType('/project/photo.jpg', 'application/octet-stream'), 'image/jpeg');
  assert.equal(previewImageType('/project/note.png', 'text/plain'), '');
  assert.equal(previewImageType('/project/example.svg', 'image/svg+xml'), '');
});

test('mobile groups local and remote Codex together while retaining device targets and clear question history', () => {
  const s = snapshot(['a', 'b', 'c']);
  s.sessions[0].provider = 'codex';
  s.sessions[1].provider = 'codex-local';
  const groups = sessionSections(s, { scope: 'all', running: false, unread: false, search: '' }, 'agent');
  assert.deepEqual(groups.map(g => g.title), ['Codex', 'Kimi Code']);
  assert.deepEqual(groups[0].data.map(r => r.deviceId), ['a', 'b']);
  const text = '<send_user_message_question_reply>[{"question":"要继续吗","answer":"继续"},{"question":"其他","answer":""}]</send_user_message_question_reply>';
  assert.deepEqual(userBubble(text), { names: [], questions: ['要继续吗', '其他'], text: '1. 继续\n2. 已跳过' });
  assert.equal(userMessage(text).text, '要继续吗\n继续\n\n其他\n已跳过');
  assert.equal(promptText(text), text);
});

// Mac builds before incremental sync reject `sync`; the phone falls back to full snapshots.
async function legacy() {
  const f = fixture(); f.reply('sync', null, '手机端不支持此操作'); await new Promise(resolve => setTimeout(resolve, 0)); return f;
}
test('mobile uses a read-only preview without rewriting the original Mac payload or outgoing text', async () => {
  const f = await legacy(); try {
    f.reply('snapshot', snapshot()); await Promise.resolve();
    let pending = f.client.select('a'); f.reply('select'); await pending;
    const raw = { ...chat('  /goal raw\n<system-reminder>retain</system-reminder>  '), model: 'vendor-alias', usage: { custom: 17 }, goal: { objective: 'client goal' } };
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '已连接', conversation: raw } });
    assert.deepEqual(f.state().conversation, raw);
    pending = f.client.select('b'); f.reply('select'); await pending;
    pending = f.client.select('a'); assert.deepEqual(f.state().conversation.turns[0].items, raw.turns[0].items); assert.equal(f.state().capabilities, null); f.reply('select'); await pending;
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '已连接', conversation: raw } });
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '正在连接', conversation: emptyConversation() } });
    assert.deepEqual(f.state().conversation, raw);
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '已连接', conversation: emptyConversation() } });
    assert.deepEqual(f.state().conversation, emptyConversation());
    const count = f.sent.length; await f.client.select('a'); assert.equal(f.sent.length, count);
    const params = { key: 'a', text: '  /goal exact text\n', messageId: 'id' };
    pending = f.client.request('send', params); assert.deepEqual(f.sent.at(-1).params, params); f.reply('send'); await pending;
  } finally { f.client.stop(); }
});
test('a late snapshot response cannot overwrite a newer pushed snapshot', async () => {
  const f = await legacy(); try { f.frame({ type: 'event', event: 'snapshot', data: snapshot(['new']) }); f.reply('snapshot', snapshot(['old'])); await Promise.resolve(); assert.equal(f.state().snapshot.sessions[0].id, 'new'); } finally { f.client.stop(); }
});
test('brief host disconnect keeps the last screen read-only, drops approvals and ignores late events', async () => {
  const f = await legacy(); try {
    f.reply('snapshot', snapshot()); await Promise.resolve(); const selected = f.client.select('a'); f.reply('select'); await selected;
    const c = { ...chat('live'), interactions: [{ interaction_id: 'approval' }] };
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '已连接', conversation: c } });
    f.frame({ type: 'event', event: 'chat', data: { key: 'b', status: '已连接', conversation: chat('wrong') } }); assert.equal(f.state().conversation.turns[0].items[0].text, 'live');
    f.frame({ type: 'host', online: false }); assert.equal(f.state().conversation.interactions.length, 0); assert.equal(f.state().conversation.turns[0].items[0].text, 'live'); assert.equal(f.state().snapshot.sessions.length, 2);
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '已连接', conversation: c } });
    f.frame({ type: 'event', event: 'snapshot', data: snapshot() });
    assert.equal(f.state().conversation.turns[0].items[0].text, 'live'); assert.equal(f.state().snapshot.sessions.length, 2);
    await assert.rejects(f.client.request('send'), /恢复/);
    f.frame({ type: 'unauthorized' }); assert.equal(f.revoked(), true); assert.equal(f.state().conversation.turns.length, 0);
  } finally { f.client.stop(); }
});
test('local agents retain their brand and device names omit duplicate labels', () => {
  assert.equal(agentBrand('codex-local'), 'codex');
  assert.equal(agentName('kimi-local'), 'Kimi Code');
  assert.equal(deviceName('本机 · Claude Code'), '本机');
  assert.equal(deviceName('Kimi Code · Mac.local'), 'Mac');
});
test('the list groups by project per device and filters running, unread and scope without duplicating rows', () => {
  const data = snapshot(); data.sessions[1] = { ...data.sessions[1], isRunning: true, unread: true };
  const all = { scope: 'all', running: false, unread: false, search: '' };
  assert.deepEqual(sessionSections(data, all, 'project').map(s => s.data.map(r => r.id)), [['a'], ['b']]);
  assert.deepEqual(sessionSections(data, all, 'recent').flatMap(s => s.data.map(r => r.id)), ['a', 'b']);
  assert.deepEqual(sessionSections(data, { ...all, running: true }, 'recent').flatMap(s => s.data.map(r => r.id)), ['b']);
  assert.deepEqual(sessionSections(data, { ...all, unread: true }, 'recent').flatMap(s => s.data.map(r => r.id)), ['b']);
  assert.deepEqual(sessionSections(data, { ...all, scope: 'a' }, 'recent').flatMap(s => s.data.map(r => r.id)), ['a']);
  assert.equal(sessionSections(data, { ...all, search: 'nothing' }, 'recent').length, 0);
});
test('local agents share one device section while unrelated remote devices stay separate', () => {
  const data = snapshot(['a', 'b', 'c']);
  data.devices = data.sessions.map((s, i) => ({ id: s.deviceId, provider: s.provider, remoteId: i < 2 ? 'localhost' : 'remote', name: i < 2 ? '本机 · Kimi Code' : 'Kimi · Remote Mac', status: 'online', access: 'ready', loading: false }));
  const sections = sessionSections(data, { scope: 'all', running: false, unread: false, search: '' }, 'device');
  assert.deepEqual(sections.map(s => s.title), ['本机', 'Remote Mac']);
  assert.equal(sections.flatMap(s => s.data).length, 3);
});
test('activity summaries follow the Mac timeline wording and finished turns keep row identity', () => {
  const items = [{ item_id: '1', type: 'tool_call', name: 'Bash', status: 'ended' }, { item_id: '2', type: 'tool_call', name: 'Bash', status: 'ended' }, { item_id: '3', type: 'tool_call', name: 'Read', status: 'ended' }];
  assert.equal(activitySummary(items, false), '查看了 1 个文件 · 运行了 2 条命令');
  assert.equal(activitySummary([...items, { item_id: '4', type: 'tool_call', name: 'Grep', status: 'running' }], true), '正在搜索 · 已查看了 1 个文件 · 运行了 2 条命令');
  const c = emptyConversation(); c.turns = [{ turn_id: 't', ordinal: 0, status: 'ended', items: [{ item_id: 'u', type: 'user_message', text: 'x' }] }];
  assert.equal(transcriptRows(c)[0], transcriptRows({ ...c })[0]);
  assert.deepEqual(userMessage('看看\n\n<attachment name="a.txt">\nbody\n</attachment>'), { names: ['a.txt'], text: '看看' });
});
test('mobile transcript preserves reply/tool order and all unphased or interrupted replies', () => {
  const c = emptyConversation(); c.turns = [{ turn_id: 't', ordinal: 0, status: 'running', items: [{ item_id: 'u', type: 'user_message' }, { item_id: 'r', type: 'assistant_message', phase: 'commentary' }, { item_id: 't1', type: 'tool_call' }, { item_id: 't2', type: 'tool_call' }, { item_id: 'r2', type: 'assistant_message' }, { item_id: 't3', type: 'tool_call' }] }];
  const rows = transcriptRows(c); assert.deepEqual(rows.map(row => row.kind), ['user','reply','activity','reply','activity']); assert.equal(rows.flatMap(row => row.items).length, 6); assert.equal(rows.at(-1)?.running, true);
});
test('tool arguments and incomplete Markdown fences remain readable without treating embedded content as instructions', () => {
  assert.equal(toolInput({ item_id: 'a', type: 'tool_call', input: { command: 'pwd' }, input_text: 'partial' }), '{\n  "command": "pwd"\n}');
  assert.deepEqual(markdownBlocks('Answer\n```ts\nlet a = 1;'), [{ type: 'text', text: 'Answer' }, { type: 'code', language: 'ts', text: 'let a = 1;' }]);
  assert.equal(promptText('hello<agent_connect_dispatch_context>hidden</agent_connect_dispatch_context>'), 'hello<agent_connect_dispatch_context>hidden</agent_connect_dispatch_context>');
});

test('explicit shutdown discards the client view and rejects an outstanding write without replay', async () => {
  const f = await legacy(); try {
    f.reply('snapshot', snapshot()); await Promise.resolve();
    const selected = f.client.select('a'); f.reply('select'); await selected;
    f.frame({ type: 'event', event: 'chat', data: { key: 'a', status: '已连接', conversation: chat('not available offline') } });
    const pending = f.client.request('send', { key: 'a', text: 'once', messageId: 'once' });
    f.client.stop(); await assert.rejects(pending, /关闭/);
    assert.equal(f.state().connected, false); assert.equal(f.state().online, false);
    assert.deepEqual(f.state().conversation, emptyConversation()); assert.equal(f.state().snapshot.sessions.length, 0);
    f.client.start();
    assert.equal(f.sent.filter(v => v.method === 'send').length, 1);
  } finally { f.client.stop(); }
});

test('current Mac builds stream patches; a patch that does not fit triggers one resync', async () => {
  const f = fixture(); try {
    const list = new SnapshotSync(), chats = new ChatSync();
    f.reply('sync', list.next(snapshot())); await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(f.state().snapshot.sessions.map(s => s.id), ['a', 'b']);
    const pending = f.client.select('a'); f.reply('select'); await pending;
    let server: Conversation = chat('hello');
    assert.equal(f.sent.find(m => m.method === 'sync').params.thin, true);
    f.frame({ type: 'event', event: 'chat.patch', data: { key: 'a', generation: 1, status: '已连接', capabilities: { models: [{ id: 'sample' }] }, patch: chats.next(server) } });
    const first = f.state().conversation.turns[0];
    server = { ...server, turns: [first, { turn_id: 'n', ordinal: 1, status: 'running', items: [{ item_id: 'x', type: 'assistant_message', text: 'stream' }] }] };
    f.frame({ type: 'event', event: 'chat.patch', data: { key: 'a', generation: 1, status: '已连接', patch: chats.next(server) } });
    server = { ...server, turns: [first, { ...server.turns[1], items: [{ item_id: 'x', type: 'assistant_message', text: 'streaming' }] }] };
    f.frame({ type: 'event', event: 'chat.patch', data: { key: 'a', generation: 1, status: '已连接', patch: chats.next(server) } });
    assert.equal(f.state().capabilities?.models[0].id, 'sample');
    assert.deepEqual(f.state().conversation, server); assert.equal(f.state().conversation.turns[0], first);
    f.frame({ type: 'event', event: 'sessions', data: list.next(snapshot(['b'])) });
    assert.deepEqual(f.state().snapshot.sessions.map(s => s.id), ['b']);
    assert.equal(f.state().capabilities, null);
    const before = f.sent.filter(v => v.method === 'sync').length;
    f.frame({ type: 'event', event: 'sessions', data: { upsert: [], remove: [] , devices: 'broken' } });
    f.frame({ type: 'event', event: 'chat.patch', data: { key: 'b', generation: 2, status: '已连接', patch: { turns: [{ id: 'missing', append: [] }] } } });
    assert.ok(f.sent.filter(v => v.method === 'sync').length <= before + 1);
  } finally { f.client.stop(); }
});

test('reopening shows the latest cached text immediately, ignores stale generations and merges against the wire base', async () => {
  const f = fixture();
  try {
    f.frame({ type: 'event', event: 'snapshot', data: snapshot() });
    f.reply('sync'); await Promise.resolve();
    const open = async (key: string) => {
      const selecting = f.client.select(key);
      f.reply('select'); await selecting;
      return f.sent.filter(v => v.method === 'select').at(-1).params.selection;
    };
    const push = (selection: number, generation: number, patch: any, preview = false) => f.frame({
      type: 'event', event: 'chat.patch', data: { key: 'a', selection, generation, status: preview ? '正在同步' : '已连接', preview, patch },
    });
    const first = await open('a');
    push(first, 1, { reset: { ...chat('yesterday'), interactions: [{ interaction_id: 'expired' }] } });
    await open('b');
    const third = await open('a');
    const shown = () => f.state().conversation.turns.at(-1)?.items.at(-1)?.text;
    assert.equal(shown(), 'yesterday');
    assert.deepEqual(f.state().conversation.interactions, []);
    push(first, 1, { reset: chat('obsolete') });
    const wire = new ChatSync();
    push(third, 3, wire.next(chat('yes')), true);
    assert.equal(shown(), 'yesterday');
    assert.equal(f.state().capabilities, null);
    push(third, 3, wire.next(chat('yes!')));
    assert.equal(shown(), 'yes!');
    push(third, 2, { reset: chat('late') });
    assert.equal(shown(), 'yes!');
    f.client.pause(); f.client.start();
    assert.equal(f.state().online, true);
    assert.equal(f.sent.filter(v => v.method === 'select').length, 3);
    f.frame({ type: 'host', online: false });
    f.frame({ type: 'host', online: true });
    assert.equal(shown(), 'yes!');
    const selection = f.sent.filter(v => v.method === 'select').at(-1).params.selection;
    push(selection, 1, { reset: emptyConversation() }, true);
    assert.equal(shown(), 'yes!');
    push(selection, 1, { reset: chat('fresh') });
    assert.equal(shown(), 'fresh');
    await open('b');
    f.frame({ type: 'event', event: 'snapshot', data: snapshot(['b']) });
    await open('a');
    assert.equal(shown(), undefined);
  } finally { f.client.stop(); }
});

test('recent chat tails are bounded, read-only and never include stale controls or oversized data', () => {
  const turns = Array.from({length: 60}, (_, i) => ({
    turn_id: String(i), ordinal: i, status: 'running', items: [
      { item_id: 'm', type: 'assistant_message', text: String(i) },
      { item_id: 'o', type: 'tool_call', output: 'x'.repeat(100000) },
    ],
  }));
  const preview = previewTurns(turns)!;
  assert.equal(preview.turns.length, 12);
  assert.equal(preview.turns.at(-1)?.items[0].text, '59');
  assert.equal(preview.turns.at(-1)?.items.length, 1);
  assert.equal(preview.turns.at(-1)?.status, 'ended');
  assert.equal(turns.at(-1)?.status, 'running');
  const history = new RecentChats();
  for (let i = 0; i < 9; i++) history.remember(String(i), { ...chat('ok'), interactions: [{ interaction_id: 'x' }] });
  assert.equal(history.take('0'), undefined);
  assert.deepEqual(history.take('1')?.interactions, []);
  history.clear();
  assert.equal(history.take('8'), undefined);
});

test('mobile model label follows the session, falls back to host defaults and scopes reasoning to the model', async () => {
  const { composerModel } = await import('../src/mobile/ui/composer-menu-types');
  const { codexModels } = await import('@agento/core/codex');
  const { RecentChats } = await import('@agento/transport/preview');
  const { reduceFrame } = await import('@agento/core/kimi');
  const models = codexModels([
    { model: 'a', displayName: 'Model A', supportedReasoningEfforts: ['low','high'], defaultReasoningEffort: 'low' },
    { model: 'b', displayName: 'Model B', isDefault: true, supportedReasoningEfforts: ['medium','high'], defaultReasoningEffort: 'medium' },
  ]);
  assert.equal(composerModel(models, {}).title, 'Model B');
  assert.equal(composerModel(models, { model: 'a' }).title, 'Model A');
  assert.equal(composerModel([], { model: 'external' }).title, 'external');
  assert.equal(composerModel(models, { model: 'Model A' }).model?.id, 'a');
  assert.equal(composerModel(models, { model: 'a', effort: 'high' }, { model: 'b' }).effort, 'medium');
  const cache = new RecentChats();
  const c = { ...chat('hello'), model: 'a', effort: 'high' };
  cache.remember('first', c);
  assert.equal(cache.take('other'), undefined);
  assert.equal(cache.take('first')?.model, 'a');
  assert.equal(reduceFrame(c, { type: 'model', agent_id: 'subagent', model: 'b' }).model, 'a');
  const updated = reduceFrame(c, { type: 'model', agent_id: 'main', model: 'b' });
  assert.equal(updated.model, 'b');
  assert.equal(composerModel(models, updated).effort, 'medium');
});

test('Agent groups preserve account targets and offline status even with the same machine name', () => {
  const s = snapshot(['a','b']);
  const view = () => sessionSections(s, { scope: 'all', running: false, unread: false, search: '' }, 'agent');
  s.devices = ['a', 'b'].map(id => ({ id, name: 'Mac.local', provider: 'kimi', remoteId: id, access: 'ready', loading: false, status: 'offline' }));
  assert.equal(view().length, 2);
  assert.ok(view().every(group => group.title.endsWith('离线')));
  s.devices[0].status = 'online';
  assert.equal(view().filter(g => g.title.endsWith('离线')).length, 1);
  s.devices[1].reconnecting = true;
  assert.ok(view().every(g => !g.title.endsWith('离线')));
});

test('Bonjour groups match across providers while same-name plain targets and individual accounts remain selectable', () => {
  const s = snapshot(['a','b','c','d','e']);
  s.devices = s.sessions.map((row,i) => {
    row.provider = i ? 'kimi' : 'codex';
    row.cwd = '/users/' + row.id + '/Garden';
    return { id: row.id, provider: row.provider, remoteId: 'env_' + row.id, name: ['Mini.local', 'mini.local', 'Mini.local', 'Mac', 'Mac'][i], status: 'online', access: 'ready', loading: false };
  });
  const all = { scope: 'all', running: false, unread: false, search: '' };
  const devices = sessionSections(s, all, 'device');
  assert.equal(devices.length, 3);
  assert.equal(new Set(devices.map(d => d.title)).size, 3);
  assert.equal(sessionSections(s, all, 'project').length, 1);
  const scope = devices.find(d => d.data.length === 3)!.id;
  const agents = sessionSections(s, { ...all, scope }, 'agent');
  assert.equal(agents.length, 3);
  assert.equal(new Set(agents.map(d => d.title)).size, 3);
  const sidebar = { pins: ['a'], folders: [{ id: 'f', name: '巡查', pinned: true, members: ['a','b','c'] }] };
  assert.deepEqual(sessionSections(s, { ...all, scope, sidebar }, 'agent').map(g => g.data.map(r => r.id)), [['a'],['b','c']]);
  s.sessions[1].remoteId = 'session_123';
  assert.deepEqual(sessionSections(s, { ...all, sidebar, search: 'MINI 巡查 123 Garden' }, 'recent')[0].data.map(r => r.id), ['b']);
});

test('cold previews cannot overwrite an authoritative list or unlock live operations', async () => {
  const f = fixture();
  try {
    f.client.hydrate(snapshot(), [['a', chat('cached')]], { pins: ['a'], folders: [] });
    assert.equal(f.state().listReady, true);
    assert.equal(f.state().capabilities, null);
    assert.deepEqual(f.state().sidebar?.pins, ['a']);
    f.frame({ type: 'event', event: 'snapshot', data: snapshot(['fresh']) });
    f.client.hydrate(snapshot(['old']), []);
    assert.equal(f.state().snapshot.sessions[0].id, 'fresh');
  } finally { f.client.stop(); }
});

test('Mac folders remain visible in every layout, including empty and not-yet-loaded folders', () => {
  const sidebar = { pins: ['a'], folders: [
    { id: 'one', name: '日常巡查', pinned: true, members: ['b'] },
    { id: 'two', name: '开发中', pinned: false, members: [] },
    { id: 'three', name: '其他', pinned: false, members: ['x'] },
  ] };
  const all = { sidebar, scope: 'all', running: false, unread: false, search: '' };
  const list = snapshot(['a','b','c']);
  for (const layout of ['recent', 'agent', 'device', 'project'] as const) {
    const sections = sessionSections(list, all, layout);
    assert.deepEqual(sections.map(s => s.data.map(v => v.id)), [['a'], ['b'], ['c'], [], []]);
    assert.equal(sections[1].folder?.pinned, true);
    const collapsed = new Set(sections.map(s => s.id));
    const closed = displayGroups(sections, collapsed);
    assert.deepEqual(closed.map(s => s.count), [1, 1, 1, 0, 0]);
    assert.equal(closed.flatMap(s => s.data).length, 0);
    const expanded = displayGroups(sections, toggleGroup(collapsed, 'folder/one'));
    assert.deepEqual(expanded.flatMap(s => s.data.map(r => r.id)), ['b']);
    assert.equal(collapsed.has('folder/one'), true);
    assert.deepEqual(sessionSections(list, { ...all, search: '开发中' }, layout).map(s => s.title), ['开发中']);
    assert.equal(sessionSections(list, { ...all, unread: true }, layout).length, 0);
    assert.equal(sessionSections(snapshot([]), all, layout).length, 3);
  }
});

test('Mac folder events beat delayed disk and network snapshots, pull to refresh repairs missed changes', async () => {
  const f = fixture();
  try {
    const workspace = { features: ['sidebar'] };
    const empty = { pins: [], folders: [] };
    const live = { pins: [], folders: [{ id: 'f', name: '新建', pinned: false, members: ['a'] }] };
    f.reply('workspace', workspace);
    await Promise.resolve();
    f.frame({ type: 'event', event: 'sidebar', data: live });
    f.client.hydrate(snapshot(), [], empty);
    f.reply('sidebar', empty);
    await Promise.resolve();
    assert.deepEqual(f.state().sidebar, live);
    const refresh = f.client.request('refresh');
    f.reply('refresh'); f.reply('workspace', workspace); await Promise.resolve();
    assert.equal(f.sent.filter(v => v.method === 'sidebar').length, 2);
    f.reply('sidebar', empty);
    await refresh;
    assert.deepEqual(f.state().sidebar, empty);
    f.frame({ type: 'event', event: 'sidebar', data: live });
    f.frame({ type: 'host', online: false });
    assert.deepEqual(f.state().sidebar, live);
    f.frame({ type: 'host', online: true });
    f.reply('workspace', workspace); await Promise.resolve();
    f.reply('sidebar', empty); await Promise.resolve();
    assert.deepEqual(f.state().sidebar, empty);
  } finally { f.client.stop(); }
});

test('one forwarded computer has distinct Agent names, projects and searches on mobile', () => {
  const data = snapshot();
  data.devices = ['codex-local','kimi-local'].map((hostName,i) => ({
    provider:'relay',hostName,id:data.sessions[i].id,remoteId:'peer:'+hostName,name:'Studio',
    access:'ready',status:'online',loading:false,
  }));
  data.sessions.forEach((s,i)=> {
    s.provider='relay';
    s.sourceProvider=data.devices[i].hostName;
  });
  const filter = {scope:'all',running:false,unread:false,search:''};
  assert.equal(sessionSections(data,filter,'device').length,1);
  assert.deepEqual(sessionSections(data,filter,'agent').map(s=>s.title),['Codex · Studio','Kimi Code · Studio']);
  assert.deepEqual(sessionSections(data,{...filter,search:'Kimi'},'agent').map(s=>s.title),['Kimi Code · Studio']);
});

test('phone shows each forwarded Agent grant and falls back only for legacy pairs', () => {
  const peer = {id:'desk',label:'Home',online:true,write:true};
  const rows = forwardingRows({...peer,agents:[
    {provider:'kimi-local',online:true,write:false},
    {provider:'codex-local',online:false,write:true},
  ]});
  assert.deepEqual(rows.map(r=>[r.title,r.value,r.detail]),[
    ['Kimi Code','仅浏览',undefined],['Codex','可执行','Agent 离线'],
  ]);
  assert.equal(forwardingRows({...peer,provider:'claude'})[0].value,'可执行');
});

test('disk arriving after live list restores only visible previews, never a live or removed chat', async () => {
  const f = fixture();
  try {
    f.frame({type:'event',event:'snapshot',data:snapshot(['a','b'])});
    const selected = f.client.select('a');
    f.client.hydrate(snapshot(['a','b','deleted']), [['a',chat('cached')],['b',chat('next')],['deleted',chat('deleted')]]);
    assert.equal(f.state().conversation.turns[0].items[0].text,'cached');
    assert.equal(f.state().capabilities,null);
    f.reply('select'); await selected;
    const next = f.client.select('b');
    assert.equal(f.state().conversation.turns[0].items[0].text,'next');
    f.reply('select'); await next;
    const removed = f.client.select('deleted');
    assert.equal(f.state().conversation.turns.length,0);
    f.reply('select'); await removed;
  } finally { f.client.stop(); }
});

import { alertBody } from '../../../packages/transport/src/alerts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentHub, type HubAdapter, type HubDevice, type HubSession } from '@agento/core/hub';
import type { ChatAgent } from '@agento/core/agent';
import { emptyConversation } from '@agento/core/kimi';
import { RelayWorkspace } from '@agento/transport/workspace';
import { agentName, matchesFocus } from '../src/mobile/presentation';
import { canCreate, modelRows, progressLabel, projectOptional, sessionStatus, validPath , outputs, nativePatch } from '../src/mobile/workflow';
import { deviceActions, forgetDeviceActions } from '../src/relay/options';
import { DraftStore } from '../src/relay/drafts';
import { uploadAttachments } from '../src/mobile/upload';


test('attention wins over ongoing or stale failed status and distinguishes questions from approvals', () => {
  const s: HubSession = { id: '1', remoteId: 'a', provider: 'kimi', deviceId: 'd', cwd: '/', updatedAt: '', title: '', preview: '', cached: false, needsAttention: true, pendingKind: 'question', isRunning: true, completionFailed: true };
  assert.equal(sessionStatus(s, false), '待回答');
  assert.equal(sessionStatus({ ...s, pendingKind: 'approval' }, false), '待审批');
  assert.equal(sessionStatus(s, true), '离线');
  assert.ok(matchesFocus(s, 'attention'));
  assert.ok(!matchesFocus(s, 'running') && !matchesFocus(s, 'failed'));
  assert.ok(matchesFocus({ ...s, needsAttention: false, isRunning: false }, 'failed'));
});

test('only online create targets are offered and model lists are not truncated', () => {
  const d: HubDevice = { id: 'id', provider: 'codex', name: 'Mac', status: 'online', access: 'ready', remoteId: 'host', loading: false };
  assert.ok(canCreate(d));
  assert.ok(!canCreate({ ...d, reconnecting: true }));
  assert.ok(!canCreate({ ...d, provider: 'cursor' }));
  assert.ok(canCreate({ ...d, provider: 'cursor' },true));
  assert.equal(agentName('opencode-web'), 'OpenCode');
  assert.equal(agentName('hermes-local'), 'Hermes');
  assert.ok(projectOptional('hermes-web') && projectOptional('openclaw') && !projectOptional('kimi'));
  assert.ok(validPath('/a b') && !validPath('relative') && !validPath('/a\0b'));
  const rows = modelRows(Array.from({ length: 30 }, (_, i) => ({ name: 'model', id: String(i), group: 'provider' })));
  assert.equal(rows[29].id, '29');
  assert.equal(rows[29].group, 'provider');
});

test('progress only follows the current turn and counts each active child once', () => {
  const c = { ...emptyConversation(), planTurn: 'old', turns: [{ turn_id: 'now', status: 'running', ordinal: 1, items: [] }],
    plan: [{ status: 'completed' }, { status: 'in_progress', step: '检查附件' }],
    tasks: [{ status: 'running', child_agent_id: 'a' }, { status: 'running', child_agent_id: 'a' }, { status: 'completed' }, { status: 'running' }] };
  assert.equal(progressLabel(c), '1 个协作 Agent · 1 个任务');
  assert.equal(progressLabel({ ...c, planTurn: 'now' }), '1/2 · 1 个协作 Agent · 1 个任务 · 检查附件');
});

test('Codex subagent status updates in the current turn do not inflate the progress count', () => {
  const ref = (id: string, status: string) => ({ item_id: id + status, type: 'subagent', agent_refs: [{ agent_id: id, status }] });
  const turn = { turn_id: 't', ordinal: 0, status: 'running', items: [ref('a', 'running'), ref('b', 'running'), ref('a', 'completed')] };
  assert.equal(progressLabel({ ...emptyConversation(), turns: [turn] }), '1 个协作 Agent');
  assert.equal(progressLabel({ ...emptyConversation(), turns: [{ ...turn, status: 'ended' }] }), '');
});

test('draft options are scoped to one chat and wiped on unpair', () => {
  const drafts = new DraftStore();
  drafts.configure('x', { permission: 'ro', effort: 'high' });
  assert.equal(drafts.options('x').permission, 'ro');
  assert.deepEqual(drafts.options('y'), {});
  drafts.clear();
  assert.deepEqual(drafts.options('x'), {});
});

test('a delayed options error cannot evict the next pairing’s catalog', async () => {
  let reject!: (e: Error) => void;
  const first = deviceActions(() => new Promise((_, fail) => { reject = fail; }), 'device');
  forgetDeviceActions();
  const next = deviceActions(async () => ({ models: [] }), 'device');
  reject(Error('disconnected'));
  await assert.rejects(first);
  assert.equal(deviceActions(async () => assert.fail(), 'device'), next);
  forgetDeviceActions();
});

test('bounded attachment batches round trip through the actual Mac workspace in order', async () => {
  let received = '';
  const agent: HubAdapter & ChatAgent = {
    restore: async () => true, devices: async () => ({ devices: [{ device_id: 'mac', alias: 'Mac', status: 'online', pairing: 'paired' }] }),
    sessions: async () => ({ items: [{ id: 'a', title: 'a', updated_at: '2026-11-27T00:00:00Z', cwd: '/test' }], has_more: false }),
    attachmentCapabilities: { files: true, images: true },
    createSession: async () => { throw Error(); }, send: async (_d, _s, _t, _m, options) => { received = options!.attachments![0].text!; },
    abort: async () => {}, answer: async () => {}, older: async () => ({ turns: [], has_more: false }),
    watch: (_d, session, frame, status) => { status('已连接'); frame({ type: 'turns', session_id: session, agent_id: 'main', turns: [], has_more: false }); return () => {}; },
  };
  const hub = new AgentHub({ kimi: agent }, () => {});
  const workspace = new RelayWorkspace(hub, () => agent, () => {});
  await hub.restore(); await hub.refresh();
  workspace.join('p');
  const key = hub.snapshot().sessions[0].id;
  await workspace.command('p', 'select', { key });
  const text = '很长的文件🙂'.repeat(50000), progress: number[] = [];
  let active = 0, peak = 0;
  try {
    const ids = await uploadAttachments(async (method, params) => {
      peak = Math.max(peak, ++active);
      try { return await workspace.command('p', method, JSON.parse(JSON.stringify(params))); }
      finally { active--; }
    }, key, [{ id: 'f', mime: 'text/plain', name: '资料.txt', text, size: Buffer.byteLength(text) }], n => progress.push(n));
    assert.equal(peak, 4);
    assert.equal(progress.at(-1), 100);
    await workspace.command('p', 'send', { key, messageId: 'id', text: '', attachmentIds: ids });
    assert.ok(received === text);
  } finally { workspace.leave('p'); }
});

test('failed attachment stops the next batch, and oversized totals never start', async () => {
  const asset = { id: 'a', name: 'test', size: 170000, mime: 'text/plain', text: 'a'.repeat(170000) };
  let calls = 0;
  await assert.rejects(uploadAttachments(async () => { if (++calls === 2) throw Error('offline'); }, 'a', [asset], () => assert.fail()), /offline/);
  assert.equal(calls, 4);
  await assert.rejects(uploadAttachments(async () => assert.fail(), 'a', [{ ...asset, text: 'a'.repeat(16777217) }], () => assert.fail()), /合计过大/);
});

test('alerts ignore initial sync, old pages, repeats and offline results and never include the session title', () => {
  const device: HubDevice = { id: 'd', provider: 'kimi', name: 'Mac', status: 'online', access: 'ready', remoteId: 'host', loading: false };
  const row: HubSession = { id: '1', remoteId: 'a', provider: 'kimi', deviceId: 'd', cwd: '/', updatedAt: '', title: 'secret', preview: '', cached: false, needsAttention: false, isRunning: true };
  const old = { sessions: [row], accounts: [], devices: [device], hasMore: false, refreshing: false };
  const done = { ...old, sessions: [{ ...row, isRunning: false }] };
  assert.equal(alertBody({ ...old, sessions: [] }, done), '');
  assert.equal(alertBody(old, done), '有任务已完成');
  assert.equal(alertBody(done, done), '');
  assert.equal(alertBody(old, { ...done, devices: [] }), '');
  assert.equal(alertBody(old, { ...old, sessions: [{ ...row, needsAttention: true }] }), '有任务等你回答或审批');
});

test('attachment drafts are isolated, bounded and cleared with the pairing', () => {
  const drafts = new DraftStore();
  for (const id of ['a','b','c','d']) drafts.keep(id, [{ id, name: 'x', mime: 'text/plain', text: id, size: 1 }]);
  assert.deepEqual(drafts.attachments('a'), []);
  assert.equal(drafts.attachments('b')[0].text, 'b');
  drafts.clear();
  assert.deepEqual(drafts.attachments('b'), []);
});
test('only successful, in-workspace artifacts are offered on phone',()=>{
  const t:any={items:[
    {outcome:'failed',changes:[{path:'failed'}]},
    {outcome:'completed',changes:[{path:'../outside'},{path:'old',kind:'delete'}]},
    {outcome:'completed',acpDiffs:[{path:'result',oldText:null,newText:'done'}]},
  ]};
  assert.deepEqual(outputs([t],'/work'),['/work/result']);
  assert.match(nativePatch(t)!,/\+done/);
});

test('goal toggle sends the edited draft and never submits a placeholder', async () => {
  const { goalText, toggleGoalPrefix, hasGoalPrefix } = await import('@agento/core/composer-goal');
  const start = toggleGoalPrefix('');
  assert.ok(hasGoalPrefix(start));
  assert.throws(() => goalText(start), /填写/);
  assert.equal(goalText(start + '保留第一行\n修改第二行'), '保留第一行\n修改第二行');
  assert.equal(toggleGoalPrefix(start + '继续'), '继续');
  assert.equal(goalText('/ac-goal\n完成需求'), '完成需求');
  assert.equal(goalText('/goals'), undefined);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { mentionNames, mentionOptions, mentionRef } from '../src/mentions.mjs';
import { installMentions } from '../src/native-mentions.mjs';
import { visibleUserText } from '../src/history.mjs';

test('one mention per Agent, readable text and no routing noise in reopened conversations', () => {
  assert.deepEqual(mentionOptions(['Codex', 'Kimi Code', 'Codex']).map((x: any) => x.label), ['Agent', 'Codex', 'Kimi Code']);
  assert.deepEqual(mentionOptions([]), []);
  const ref = mentionRef('Kimi Code');
  const text = ref.ref + ' 请和 @Codex 一起查一下';
  assert.equal(ref.clipboardText, '@Kimi Code');
  assert.deepEqual(mentionNames(text), ['Kimi Code', 'Codex']);
  assert.equal(visibleUserText(text), text);
  assert.deepEqual(mentionNames('@agent 帮我看看'), ['Agent']);
  assert.deepEqual(mentionNames('git@codex.example @AgentConnect `@Agent`\n> @Codex\n```md\n@Kimi Code\n```'), []);
});

function fixture() {
  const remote = (id: string, provider: string) => ({ id, remoteId: id, provider, name: id, access: 'ready', status: 'online' });
  const devices = [remote('a', 'codex'), remote('b', 'kimi'), remote('localhost', 'codex'), { ...remote('offline', 'kimi'), status: 'offline' }];
  const index = { devices, sessions: devices.map(d => ({ deviceId: d.id, cwd: '/' + d.id, updatedAt: '2026-12-01' })) };
  const writes: any[] = [], approvals: any[] = [];
  const events: Record<string, any> = {};
  const ctx: any = { on: (name: string, fn: Function) => { events[name] = fn; } };
  const policy = { decision: 'allowed-once', before: () => {} };
  const tools: any = {};
  const agent = { session: { id: 'original' }, ctx: {
    on() {},
    get: (key: string) => key === 'tools' ? { register: (tool: any) => {
      tools.live = tool;
      return () => { delete tools.live; };
    } } : { request: (req: any) => { approvals.push(req); policy.before(); return policy.decision; } },
  } };
  ctx.agents = { get: () => agent };
  const source = { index, rows: new Map(), updateIndex() {},
    call: async (method: string, params: any) => {
      if (method === 'index') return index;
      if (params?.action === 'canLead') return true;
      if (method === 'studio') return [
        ...writes.map(w => ({ ...w, status: 'completed', summary: 'done' })),
        { ...writes[0], source: 'other', summary: 'private' },
      ];
      assert.equal(method, 'approvedDispatch');
      writes.push(params);
      return { conversationId: 'child' + writes.length };
    } };
  const prompt = installMentions(ctx, source);
  const input = (text: string, principal?: string) => {
    const content = [{ type: 'text', text }];
    return prompt(() => events['session/event'](agent.session, { type: 'user/message', data: {
      source: { kind: 'user', rpcId: 'request', principal }, content,
    } }), { sessionId: agent.session.id, requestId: 'request', content });
  };
  const exec = { signal: new AbortController().signal, agent, callId: '1' };
  const run = (action: string, tasks?: any[]) => tools.live.execute({ action, tasks }, exec);
  return { input, exec, run, tools, events, writes, approvals, policy, devices };
}

const a = { deviceId: 'a', cwd: '/a', role: '审查项目 A' };
const b = { deviceId: 'b', cwd: '/b', role: '对照项目 B' };

test('native DSH mention exposes only paired online matches and confirms one batch before sending', async () => {
  const f = fixture();
  await f.input('普通消息');
  assert.equal(f.tools.live, undefined);
  await f.input('@Codex 看一下');
  assert.deepEqual(JSON.parse(await f.run('targets')).map((t: any) => t.deviceId), ['a']);
  await assert.rejects(f.run('send', [b]), /不在线/);
  await assert.rejects(f.run('send', [{ ...a, cwd: '/private' }]), /远程项目/);
  assert.equal(f.approvals.length, 0);
  await f.input('@Agent 并行检查');
  assert.equal(f.writes.length, 0);
  const result = JSON.parse(await f.run('send', [a, { ...b, model: 'slax/claude-opus-5.5', effort: 'high' }]));
  assert.equal(f.writes[1].model, 'slax/claude-opus-5.5');
  assert.equal(f.writes[1].effort, 'high');
  assert.match(f.approvals[0].reason, /claude-opus-5.5/);
  assert.equal(f.approvals.length, 1);
  assert.match(f.approvals[0].reason, /审查项目 A/);
  assert.equal(f.writes.length, 2);
  assert.equal(f.writes[0].source, 'original');
  assert.ok(f.writes.every(w => !w.dispatch && !w.mentionContext));
  assert.notEqual(f.writes[0].requestKey, f.writes[1].requestKey);
  assert.equal(result.tasks.length, 2);
  assert.equal(result.tasks[0].summary, 'done');
  assert.doesNotMatch(f.writes[0].prompt, /对照项目 B/);
  assert.doesNotMatch(await f.run('status'), /private/);
  await f.input('后续没有提及');
  await assert.rejects(f.run('send', [a]), /没有授权/);
  f.events.dispose();
  assert.equal(f.tools.live, undefined);
});

test('cancelled, stale, wrong-session and non-owner turns cannot dispatch', async () => {
  const f = fixture();
  await f.input('@Agent 测试', 'guest');
  await assert.rejects(f.run('targets'), /没有授权/);
  await f.input('@Agent 测试');
  await assert.rejects(f.tools.live.execute({ action: 'targets' }, { ...f.exec, agent: { session: { id: 'other' } } }), /没有授权/);
  f.policy.decision = 'cancelled';
  assert.match(await f.run('send', [a]), /未获确认/);
  f.policy.decision = 'allowed-once';
  f.policy.before = () => { f.devices[0].status = 'offline'; };
  await assert.rejects(f.run('send', [a]), /远程项目/);
  assert.equal(f.writes.length, 0);
});

test('native DSH dispatch preserves the entire WorkBuddy destination and never offers the other one', async () => {
  assert.deepEqual(mentionNames('@WorkBuddy 电脑助手 试试 @workbuddy　云端任务'), ['WorkBuddy 电脑助手', 'WorkBuddy 云端任务']);
  assert.deepEqual(mentionNames('@WorkBuddy 电脑助手x'), []);
  assert.deepEqual(mentionNames('@WorkBuddy 用老称呼'), ['WorkBuddy 云端任务']);
  const f = fixture();
  f.devices[0].provider = 'workbuddy';
  f.devices[1].provider = 'workbuddy-pc';
  await f.input('@WorkBuddy 电脑助手 查看日程');
  assert.deepEqual(JSON.parse(await f.run('targets')).map((d: any) => [d.deviceId, d.projects]), [['b', ['/']]]);
  await assert.rejects(f.run('send', [{ ...a, cwd: '/' }]), /不在线/);
  await f.run('send', [{ ...b, cwd: '/' }]);
  assert.equal(f.writes[0].deviceId, 'b');
  assert.match(f.approvals[0].reason, /电脑助手的现有对话/);
  await f.input('@WorkBuddy 云端任务 查看日程');
  assert.deepEqual(JSON.parse(await f.run('targets')).map((d: any) => d.deviceId), ['a']);
  f.events.dispose();
});

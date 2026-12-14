import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDispatch, dispatchResultPrompt, finishedAssistantMessage, contextTag } from '../src/text-dispatch';
import { TextDispatcher } from '../src/text-dispatch-runner';
import { parseLaunchArgs, parseEnvironment, localAgentSettings, reservedLaunchArg } from '../src/local-launch';
import { codexPermission, codexFullAccess } from '../src/codex';
import { visiblePrompt } from '../src/hub';

const block = (body: string) => 'text\n```agent-connect\n' + body + '\n```\n';
const entry = (key: string, text: string, turn = 't1') => ({ key, conversation: { turns: [{ turn_id: turn, ordinal: 0, status: 'ended', items: [{ item_id: 'a', type: 'assistant_message', text }] }], interactions: [], hasMore: false } }) as any;
const flush = () => new Promise(r => setTimeout(r, 0));

function harness(enabled = true) {
  const replies: [string, string][] = [], runs: string[] = [], changed: string[] = [];
  const d = new TextDispatcher({ enabled: () => enabled, run: async (_k, r) => { runs.push(r.action); if (r.action === 'read_conversation') throw new Error('missing'); return [{ id: 'dev', name: 'Mac' }]; }, reply: async (k, t) => { replies.push([k, t]); }, changed: k => { changed.push(k); }, persist: () => {} });
  return { d, replies, runs, changed };
}

test('dispatch blocks parse into requests and malformed ones are reported', () => {
  const { requests, errors } = parseDispatch(block('{"action":"list_devices"}') + block('{"action":"create_task","deviceId":"d","cwd":"/p","prompt":"x","requestKey":"k"}') + block('{oops') + block('{"action":"rm"}'), 'm');
  assert.deepEqual(requests.map(r => [r.id, r.action]), [['m#0', 'list_devices'], ['m#1', 'create_task']]);
  assert.deepEqual(requests[1].args, { deviceId: 'd', cwd: '/p', prompt: 'x', requestKey: 'k' });
  assert.equal(errors.length, 2);
});

test('results go back inside the hidden context tag and are capped', () => {
  const text = dispatchResultPrompt([{ request: { id: '1', action: 'list_devices', args: {} }, ok: true, value: 'x'.repeat(70000) }]);
  assert.ok(text.startsWith('<' + contextTag + '>'));
  assert.ok(text.includes('…(truncated)'));
  assert.ok(text.length < 61000);
});

test('nothing is read while a turn is still running', () => {
  const c: any = { turns: [{ turn_id: 'a', status: 'ended', items: [{ item_id: '1', type: 'assistant_message', text: 'done' }] }, { turn_id: 'b', status: 'running', items: [{ item_id: '2', type: 'assistant_message', text: 'partial' }] }], interactions: [] };
  assert.equal(finishedAssistantMessage(c), undefined);
  c.turns[1].status = 'ended';
  assert.equal(finishedAssistantMessage(c)?.text, 'partial');
});

test('the empty marker turn Claude-style clients append does not hide the reply', () => {
  const c: any = { turns: [{ turn_id: 'u', status: 'ended', items: [{ item_id: 'q', type: 'user_message', text: 'go' }] }, { turn_id: 'a', status: 'ended', items: [{ item_id: '1', type: 'assistant_message', text: 'reply' }, { item_id: '2', type: 'tool_call' }] }, { turn_id: 'run:x', status: 'ended', items: [] }], interactions: [] };
  assert.equal(finishedAssistantMessage(c)?.text, 'reply');
  c.turns.push({ turn_id: 'tool', status: 'ended', items: [{ item_id: 't', type: 'tool_call' }] });
  assert.equal(finishedAssistantMessage(c), undefined);
});

test('briefed conversations run reads automatically and reply once with results', async () => {
  const { d, replies, runs } = harness();
  assert.match(d.prompt('k', 'hello', true), /agent-connect/);
  assert.equal(d.prompt('k', 'again', false), 'again');
  assert.equal((d.prompt('n', '<agent_connect_dispatch_context>brief</agent_connect_dispatch_context>\nx', true).match(/<(?!\/)agent_connect_dispatch_context>/g) || []).length, 1);
  const e = entry('k', block('{"action":"list_devices"}') + block('{"action":"read_conversation","conversationId":"x"}'));
  d.observe(e, { type: 'turn.ended' }); d.observe(e, { type: 'turn.ended' }); await flush();
  assert.deepEqual(runs, ['list_devices', 'read_conversation']);
  assert.equal(replies.length, 1);
  const payload = JSON.parse(replies[0][1].slice(contextTag.length + 2, replies[0][1].indexOf('</')));
  assert.deepEqual(payload.results.map((r: any) => r.ok), [true, false]);
});

test('tasks wait for the user; a rejection is reported without running', async () => {
  const { d, replies, runs } = harness();
  d.prompt('k', 'go', true);
  d.observe(entry('k', block('{"action":"create_task","deviceId":"d","cwd":"/p","prompt":"build","requestKey":"r"}')), { type: 'turn.ended' }); await flush();
  const [card] = d.pending('k');
  assert.equal(card.kind, 'approval'); assert.equal(card.request.dispatch_task.prompt, 'build'); assert.equal(card.request.dispatch_task.cwd, '/p');
  assert.equal(replies.length, 0);
  await d.answer('k', card.interaction_id, { decision: 'rejected' });
  assert.deepEqual(runs, []); assert.equal(d.pending('k').length, 0);
  assert.match(replies[0][1], /用户拒绝/);
});

test('approved tasks run; history and unbriefed conversations never do', async () => {
  const { d, runs } = harness();
  d.observe(entry('old', block('{"action":"list_devices"}')), { type: 'turns' }); await flush();
  assert.deepEqual(runs, []);
  d.prompt('k', 'go', true);
  d.observe(entry('k', block('{"action":"create_task","deviceId":"d","cwd":"/p","prompt":"x","requestKey":"r"}')), { type: 'turn.ended' }); await flush();
  await d.answer('k', d.pending('k')[0].interaction_id, { decision: 'approved' });
  assert.deepEqual(runs, ['create_task']);
});

test('automatic replies stop after six rounds until the user speaks', async () => {
  const { d, replies } = harness();
  d.prompt('k', 'go', true);
  for (let i = 0; i < 9; i++) { d.observe(entry('k', block('{"action":"list_devices"}'), 't' + i), { type: 'turn.ended' }); await flush(); }
  assert.equal(replies.length, 6);
  d.userSent('k');
  d.observe(entry('k', block('{"action":"list_devices"}'), 'ordinary'), { type: 'turn.ended' }); await flush();
  assert.equal(replies.length, 6);
  d.prompt('k', '@Agent inspect', false);
  d.observe(entry('k', block('{"action":"list_devices"}'), 'again'), { type: 'turn.ended' }); await flush();
  assert.equal(replies.length, 7);
});

test('disabled dispatch neither briefs nor executes', async () => {
  const { d, runs } = harness(false);
  assert.equal(d.prompt('k', 'hi', true), 'hi');
  d.observe(entry('k', block('{"action":"list_devices"}')), { type: 'turn.ended' }); await flush();
  assert.deepEqual(runs, []);
});

test('launch arguments split like a shell and reject protocol flags', () => {
  assert.deepEqual(parseLaunchArgs(`--model "claude sonnet" --add-dir '/a b' x\\ y`), ['--model', 'claude sonnet', '--add-dir', '/a b', 'x y']);
  assert.throws(() => parseLaunchArgs('--model "x'), /引号/);
  assert.equal(reservedLaunchArg('claude', ['--resume=abc']), '--resume=abc');
  assert.equal(reservedLaunchArg('codex-local', ['-c', 'model="o3"']), undefined);
  assert.throws(() => localAgentSettings('claude', { extraArgs: '--print' }), /由 App 控制/);
});

test('environment lines are validated and PATH stays with the app', () => {
  assert.deepEqual(parseEnvironment('# c\nA=1\n\nB_2 = x=y'), { A: '1', B_2: ' x=y' });
  assert.throws(() => parseEnvironment('PATH=/tmp'), /PATH/);
  assert.throws(() => parseEnvironment('1A=x'), /KEY=VALUE/);
  assert.throws(() => parseEnvironment("private-token"), (e: Error) => !e.message.includes("private-token"));
});

test('local agent settings default to full access and keep previous values', () => {
  assert.equal(localAgentSettings('claude', {}).fullAccess, true);
  const saved = localAgentSettings('claude', { fullAccess: false, extraArgs: '--model opus', environment: 'X=1' });
  assert.deepEqual(localAgentSettings('claude', { enabled: false }, saved), { ...saved, enabled: false });
});

test('Codex full access needs both no approvals and no sandbox', () => {
  assert.equal(codexPermission('never', { type: 'dangerFullAccess' }), codexFullAccess);
  assert.equal(codexPermission('never', { type: 'workspaceWrite' }), 'never');
  assert.equal(codexPermission(undefined, undefined), undefined);
});

test('list titles and previews hide full and truncated attachment metadata', () => {
  const title = '请查看附件';
  const prompt = title + '\n\n<agent_connect_media>{"names":["qa.png"],"paths":["/session/qa.png"]}</agent_connect_media>';
  assert.equal(visiblePrompt(prompt), title);
  assert.equal(visiblePrompt(prompt.slice(0, 70)), title);
});

test('list titles hide the prepended dispatch and handoff context', () => {
  assert.equal(visiblePrompt('<agent_connect_dispatch_context>rules</agent_connect_dispatch_context>\n修一下登录'), '修一下登录');
  assert.equal(visiblePrompt('<agent_connect_dispatch_context>rules that were cut at 240 chars'), '');
  assert.equal(visiblePrompt('plain'), 'plain');
  assert.equal(visiblePrompt('<agent_connect_dispatch_context>rules</agent_connect_dispatch_context>\n<agent_connect_dispatch_context>brief</agent_connect_dispatch_context>\n继续'), '继续');
});

test('compatibility dispatch waits outside chat and drops stale replies after a user interruption', async () => {
  for (const interrupt of [true, false]) {
    let finish!: (v: any) => void;
    const replies: string[] = [];
    const d = new TextDispatcher({ enabled: () => true, run: async () => ({ taskId: 'child' }),
      wait: () => new Promise(r => { finish = r; }), reply: async (_, text) => { replies.push(text); }, changed() {}, persist() {} });
    d.prompt('p', 'hello', true);
    d.observe(entry('p', block('{"action":"create_task","requestKey":"1"}')), { type: 'turn.ended' });
    await d.answer('p', d.pending('p')[0].interaction_id!, { decision: 'approved' });
    assert.equal(replies.length, 0);
    if (interrupt) d.userSent('p');
    finish({ status: 'completed', summary: 'final answer' });
    await flush();
    assert.equal(replies.length, interrupt ? 0 : 1);
    if (!interrupt) assert.match(replies[0], /final answer/);
  }
});

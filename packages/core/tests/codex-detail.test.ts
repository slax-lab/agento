import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodexDetails } from '../src/codex-detail';
import { codexTurn } from '../src/codex';
import { emptyConversation, reduceFrame } from '../src/kimi';
import type { AppStream } from '../src/stdio';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const summary = { id: 't', status: 'completed', itemsView: 'summary' };
const entries = (...ids: string[]) => ids.map(id => ({ turnId: 't', item: { id } }));
const read = (rpc: AppStream['rpc']) => ({ rpc } as AppStream);
const ready = () => false;

test('Codex tabs show summaries first, share a page queue and never resume or reload finished tools', async () => {
  const calls: string[] = [], results: string[] = [];
  let busy = 0, peak = 0;
  const stream = read(async (method, p) => {
    if (method === 'thread/turns/list') {
      assert.equal(p.itemsView, 'summary');
      return { data: [summary] };
    }
    calls.push([method, p.threadId, p.cursor || 'first'].join('/'));
    peak = Math.max(++busy, peak);
    await tick();
    busy--;
    return p.cursor ? { data: entries('user') } : { data: entries('answer', 'tool'), nextCursor: 'older' };
  });
  const tabs = [new CodexDetails('a'), new CodexDetails('b')];
  const publish = (t: any) => results.push(t.items.map((i: any) => i.id).join(','));
  for (const tab of tabs) tab.hydrate(stream, (await tab.recent(stream)).data, ready, publish);
  for (let i = 0; i < 6; i++) await tick();
  for (const tab of tabs) tab.hydrate(stream, [summary], ready, publish);
  await tick();
  assert.equal(peak, 1);
  assert.deepEqual(calls, ['a/first', 'b/first', 'a/older', 'b/older'].map(s => 'thread/items/list/' + s));
  assert.deepEqual(results, ['user,tool,answer', 'user,tool,answer']);
});

test('a running Codex turn reuses its prefix, updates the overlapping tail and drops stale reads', async () => {
  let calls = 0, paused = false;
  const stream = read(async () => {
    calls++;
    if (calls === 1) return { data: entries('tool', 'user') };
    return { data: entries('answer', 'tool'), nextCursor: 'not-needed' };
  });
  const reader = new CodexDetails('one');
  const results: any[] = [];
  const load = (status: string) => reader.hydrate(stream, [{ ...summary, status }], () => paused, t => results.push(t));
  load('inProgress');
  await tick();
  load('inProgress');
  await tick();
  assert.equal(calls, 2);
  assert.deepEqual(results[1].items.map((i: any) => i.id), ['user', 'tool', 'answer']);
  load('completed');
  paused = true;
  await tick();
  assert.equal(results.length, 2);
  paused = false;
  load('completed');
  await tick();
  assert.equal(results[2].status, 'completed');
});

test('a Codex server without thread/items/list falls back to native full turns once', async () => {
  const reader = new CodexDetails('old');
  const methods: string[] = [];
  const stream = read(async (method, p) => {
    methods.push(p.itemsView || method);
    if (!p.itemsView) throw Object.assign(Error('unsupported'), { code: -32601 });
    return { data: [{ ...summary, itemsView: 'full' }] };
  });
  const received: string[] = [];
  reader.hydrate(stream, [summary], ready, t => received.push(t.itemsView));
  await tick();
  await reader.recent(stream);
  assert.deepEqual(received, ['full']);
  assert.deepEqual(methods, ['thread/items/list', 'full', 'full']);
});

test('summary updates preserve hydrated Codex tools and earlier turns', () => {
  const user = { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'message' }] };
  const tool = { type: 'commandExecution', id: 'tool', command: 'pwd', status: 'completed' };
  const answer = { type: 'agentMessage', id: 'answer', text: 'done' };
  const page = { type: 'turns', provider: 'codex', agent_id: 'main', has_more: false };
  const first = reduceFrame(emptyConversation(), { ...page, turns: [
    codexTurn({ ...summary, id: 'old', items: [user] }, 0),
    codexTurn({ ...summary, itemsView: 'full', items: [user, tool, answer] }, 1),
  ] });
  const next = reduceFrame(first, { ...page, history_replay: false, turns: [codexTurn({ ...summary, items: [user, answer] }, 1)] });
  assert.deepEqual(next.turns.map(t => t.turn_id), ['old', 't']);
  assert.deepEqual(next.turns[1].items.map(i => i.item_id), ['u', 'tool', 'answer']);
  assert.equal(next.turns[1].items_complete, true);
});

test('Codex settles a live prompt once across new rollout IDs and keeps a repeated steer distinct', () => {
  const prompt = (id: string, clientId: string) => ({ type: 'userMessage', id, clientId, content: [{ type: 'text', text: 'again' }] });
  const reply = { type: 'agentMessage', id: 'a', text: 'answer', phase: 'final_answer' };
  const tool = { type: 'commandExecution', id: 'c', command: 'ls' };
  const frame = (items: any[], status = 'completed') => codexTurn({ ...summary, status, items }, 0);
  const start = reduceFrame(emptyConversation(), { type: 'turn.started', turn: frame([prompt('live', 'one'), tool], 'inProgress') });
  const end = reduceFrame(start, { type: 'turn.ended', turn: frame([prompt('stored', 'one'), reply]) });
  assert.deepEqual(end.turns[0].items.map(i => i.item_id), ['stored', 'c', 'a']);
  const again = reduceFrame(end, { type: 'turns', provider: 'codex', turns: [frame([prompt('stored', 'one'), prompt('more', 'two'), reply])] });
  assert.deepEqual(again.turns[0].items.map(i => i.item_id), ['stored', 'c', 'more', 'a']);
  const page = (items: any[], itemsView = 'summary') => ({ type: 'turns', provider: 'codex', turns: [codexTurn({ ...summary, itemsView, items }, 0)] });
  const q = prompt('q', 'one');
  for (const itemsView of ['summary', 'full']) {
    const late = reduceFrame(reduceFrame(emptyConversation(), page([reply])), page([q, reply], itemsView));
    const partial = reduceFrame(reduceFrame(emptyConversation(), page([q])), page([reply], itemsView));
    for (const chat of [late, partial]) assert.deepEqual(chat.turns[0].items.map(i => i.item_id), ['q', 'a']);
  }
});

test('a completed Codex page repairs legacy cached echoes and preserves tool order before the final answer', () => {
  const prompt = { type: 'userMessage', id: 'q', content: [{ type: 'text', text: 'same' }] };
  const answer = { type: 'agentMessage', id: 'a', phase: 'final_answer', text: 'done' };
  const page = (items: any[], itemsView = 'full') => ({ type: 'turns', provider: 'codex', turns: [codexTurn({ ...summary, itemsView, items }, 0)] });
  const old = reduceFrame(emptyConversation(), page([prompt, answer, { ...prompt, id: 'extra' }]));
  const fixed = reduceFrame(old, page([{ ...prompt, clientId: 'req' }, answer]));
  assert.deepEqual(fixed.turns[0].items.map(i => i.item_id), ['q', 'a']);
  const tools = ['c1', 'c2'].map(id => ({ type: 'commandExecution', id, command: 'ls' }));
  const initial = reduceFrame(emptyConversation(), page([prompt, ...tools]));
  const final = reduceFrame(initial, page([prompt, answer], 'summary'));
  assert.deepEqual(final.turns[0].items.map(i => i.item_id), ['q', 'c1', 'c2', 'a']);
});

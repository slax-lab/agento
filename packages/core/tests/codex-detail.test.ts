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

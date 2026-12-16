import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DispatchJournal, type DispatchRecord } from '../src/dispatch-journal';
import { emptyConversation } from '../src/kimi';

const row = (id: string, source = 'source-a'): DispatchRecord => ({ id, source, requestKey: 'one', deviceId: 'device', deviceName: 'Mac', provider: 'kimi', cwd: '/project', prompt: 'work', reason: 'local build', status: 'submitting', createdAt: 1, updatedAt: 1, taskId: 'target-' + id });
test('Dispatch identity survives restart, isolates sources, and rejects changed duplicate requests', () => {
  let saved: DispatchRecord[] = [];
  const journal = new DispatchJournal(rows => { saved = JSON.parse(JSON.stringify(rows)); });
  journal.add(row('a')); journal.add(row('b', 'source-b'));
  const restored = new DispatchJournal(() => {}); restored.restore(saved);
  assert.equal(restored.rows[0].status, 'unknown');
  assert.equal(restored.previous('source-b', 'one', { deviceId: 'device', cwd: '/project', prompt: 'work' })?.id, 'b');
  assert.throws(() => restored.previous('source-a', 'one', { deviceId: 'other', cwd: '/project', prompt: 'work' }), /different task/);
  assert.equal(restored.previous('unrelated', 'one', { deviceId: 'device', cwd: '/project', prompt: 'work' }), undefined);
});
test('Dispatch tracks approvals and completion, never treats accepted or empty idle as complete', () => {
  const journal = new DispatchJournal(() => {}); journal.add(row('a')); journal.update('a', { status: 'accepted' });
  const c = emptyConversation();
  journal.event('target-a', c, { type: 'turns', turns: [], has_more: false }); assert.equal(journal.rows[0].status, 'accepted');
  c.turns = [{ turn_id: 't', ordinal: 0, status: 'running', items: [] }]; journal.event('target-a', c, { type: 'turn.started' }); assert.equal(journal.rows[0].status, 'running');
  c.interactions = [{ interaction_id: 'i', kind: 'approval', request: {} }]; journal.event('target-a', c, { type: 'interaction' }); assert.equal(journal.rows[0].status, 'needs_attention');
  c.interactions = []; c.turns[0].status = 'ended'; c.turns[0].items = [{ item_id: 'answer', type: 'assistant_message', text: 'done' }];
  journal.event('target-a', c, { type: 'turn.ended', turn: c.turns[0] }); assert.equal(journal.rows[0].status, 'completed'); assert.equal(journal.rows[0].summary, 'done');
  c.turns[0].status = 'interrupted'; journal.event('target-a', c, { type: 'turn.ended', turn: c.turns[0] }); assert.equal(journal.rows[0].status, 'stopped');
  c.error = 'failed'; journal.event('target-a', c, { type: 'turns.failed' }); assert.equal(journal.rows[0].status, 'failed');
});

test('dispatch wait is source scoped, wakes on an event, and only returns the current final answer', async () => {
  const j = new DispatchJournal(() => {});
  j.add({ ...row('a'), status: 'running', model: 'm' });
  assert.throws(() => j.wait('other', 'target-a'));
  assert.throws(() => j.previous('source-a', 'one', row('a')));
  assert.equal((await j.wait('source-a', 'target-a', 5)).status, 'running');
  const pending = j.wait('source-a', 'target-a');
  const turn = { turn_id: 't', ordinal: 1, status: 'ended', items: [{ item_id: 'r', type: 'reasoning', text: 'secret' }, { item_id: 'a', type: 'assistant_message', text: 'result' }] };
  j.event('target-a', { turns: [turn], interactions: [], hasMore: false }, { type: 'turn.ended', turn });
  const result = await pending;
  assert.equal(result.summary, 'result'); assert.equal(result.status, 'completed');
  assert.doesNotMatch(JSON.stringify(result), /secret|prompt|turns/);
  const other = { ...turn, turn_id: 'later', items: [{ item_id: 'new', type: 'assistant_message', text: 'unrelated' }] };
  j.event('target-a', { turns: [turn, other], interactions: [], hasMore: false }, { type: 'turn.ended', turn: other });
  assert.deepEqual(await j.wait('source-a', 'target-a'), result);
});

test('abandoning a wait never cancels or resubmits the child task', async () => {
  const j = new DispatchJournal(() => {});
  j.add({ ...row('a'), status: 'accepted' });
  const waiting = j.wait('source-a', 'target-a', 10000);
  j.cancelWaits('source-a');
  assert.equal((await waiting).status, 'accepted');
  j.update('a', { status: 'completed', summary: 'done' });
  assert.equal((await j.wait('source-a', 'target-a')).summary, 'done');
});

test('multiple WorkBuddy tasks in one mailbox never return old replies or each other’s results', async () => {
  const journal = new DispatchJournal(() => {});
  for (const id of ['one', 'two']) journal.add({ ...row(id), provider: 'workbuddy-pc', taskId: 'mailbox' });
  const old = { turn_id: 'prior', ordinal: 1, status: 'ended', items: [{ item_id: '1', type: 'assistant_message', text: 'old' }] };
  journal.event('mailbox', { ...emptyConversation(), turns: [old] }, { type: 'turns' });
  assert.throws(() => journal.wait('source-a', 'mailbox'));
  journal.update('two', { status: 'completed', summary: 'second' });
  assert.equal((await journal.wait('source-a', 'two', 0)).summary, 'second');
  assert.equal((await journal.wait('source-a', 'one', 0)).summary, undefined);
  assert.throws(() => journal.wait('source-b', 'two'));
});

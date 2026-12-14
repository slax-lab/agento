import assert from 'node:assert/strict';
import test from 'node:test';
import { History } from '../src/history.mjs';
import { codexItem, codexTurn } from '@agento/core/codex';
import { emptyConversation, reduceFrame, type Turn } from '@agento/core/kimi';
import { ChatSync } from '@agento/transport/sync';

const user = { type: 'userMessage', id: 'u', content: [{ text: '请继续' }] };
const answer = { type: 'agentMessage', id: 'a', text: '看到这里' };
const turn = (status: string, items: unknown[], itemsView = 'full') => codexTurn({ status, itemsView, id: 't', items }, 0);
const replay = (t: Turn) => ({ type: 'turns', agent_id: 'main', turns: [t], has_more: false });
const running = reduceFrame(emptyConversation(), replay(turn('inProgress', [user, { ...answer, text: '' }])));
const partial = reduceFrame(running, { type: 'item.delta', turn_id: 't', item_id: 'a', field: 'text', delta: answer.text });
const stopped = turn('interrupted', [user]);
const history = () => new History({ id: 'device/session', provider: 'codex' });

test('Codex stop, full reread, cache reopen and next prompt commit the partial reply once in DSH', () => {
  const h = history(), sync = new ChatSync();
  h.update({ received: true, patch: sync.next(partial) });
  assert.equal((h.active as { text: string } | null)?.text, answer.text);
  let c = reduceFrame(partial, { type: 'turn.ended', turn: turn('interrupted', [], 'notLoaded') });
  const frames = h.update({ received: true, patch: sync.next(c) });
  assert.ok(frames.some((f: any) => f.frame?.outcome?.kind === 'committed'));
  assert.equal(h.records.at(-1).data.reason.kind, 'aborted');
  for (const history_replay of [false, true]) {
    c = reduceFrame(c, { ...replay(stopped), history_replay });
    h.update({ received: true, patch: sync.next(c) });
  }
  c = reduceFrame(JSON.parse(JSON.stringify(c)), replay(stopped));
  const reopened = history();
  reopened.update({ received: true, patch: { reset: c } });
  c = reduceFrame(c, { type: 'turn.started', turn: { ...turn('inProgress', [user]), turn_id: 'second', ordinal: 1 } });
  h.update({ received: true, patch: sync.next(c) });
  for (const view of [h, reopened]) {
    assert.deepEqual(view.records.filter((r: any) => r.type === 'assistant/message').map((r: any) => r.data.message.content[0].text), [answer.text]);
  }
});
test('empty item end and truncated cancel retain the delta, authoritative final text and deletions win', () => {
  const ended = reduceFrame(partial, { type: 'item.ended', turn_id: 't', item: codexItem({ ...answer, text: '' }) });
  const kimi = reduceFrame(ended, { type: 'turn.ended', turn: { ...stopped, outcome: 'cancelled' } });
  assert.equal(kimi.turns[0].items.at(-1)?.text, answer.text);
  assert.equal(reduceFrame(kimi, replay(turn('completed', [user]))).turns[0].items.at(-1)?.text, answer.text);
  for (const [id, text, expected] of [['a', '看', answer.text], ['new', '看', answer.text], ['new', answer.text, answer.text], ['a', '更正', '更正']]) {
    const items = reduceFrame(kimi, replay(turn('interrupted', [user, { ...answer, id, text }]))).turns[0].items;
    assert.equal(items.length, 2);
    assert.equal(items[1].text, expected);
  }
  const removed = reduceFrame(partial, { type: 'item.removed', turn_id: 't', item_id: 'a' });
  assert.equal(reduceFrame(removed, replay(stopped)).turns[0].items.length, 1);
  assert.equal(reduceFrame(partial, replay(turn('completed', [user]))).turns[0].items.length, 1);
  assert.equal(reduceFrame(kimi, { type: 'turns', turns: [] }).turns.length, 0);
  assert.equal(reduceFrame(partial, replay({ ...stopped, turn_id: 'different' })).turns[0].items.length, 1);
});

test('DSH commits each response in its own step before later matches reach the renderer', () => {
  for (const outcome of ['interrupted', 'completed', 'delayed-stop']) {
    const h = history();
    const intro = { ...answer, id: 'intro', text: '先检查一下' };
    const tool = { type: 'commandExecution', id: 'tool', command: 'pwd', status: 'completed', aggregatedOutput: 'test' };
    const items = [user, intro, tool, answer];
    const live = turn('inProgress', items);
    const second = { ...turn('inProgress', [user]), turn_id: 'second', ordinal: 1 };
    h.update({ received: true, patch: { reset: { ...emptyConversation(), turns: [live] } } });
    const active = h.active as any;
    assert.equal(active.step, 2);
    const settled = outcome === 'delayed-stop' ? live : turn(outcome, items);
    const frames = h.update({ received: true, patch: { reset: { ...emptyConversation(), turns: [settled, second] } } });
    const commit = frames.findIndex((f: any) => f.event?.type === 'assistant/message');
    assert.ok(commit >= 0);
    const record = (frames[commit] as any).event;
    assert.equal(record.data.step, 2);
    assert.equal(!!record.data.interrupted, outcome !== 'completed');
    const end = (frames[commit + 1] as any).frame;
    assert.equal(end.attemptId, active.id);
    assert.equal(end.outcome.seq, record.seq);
    assert.equal((frames[commit + 2] as any).event.type, 'step/end');
    assert.equal(h.active, null);
    const view = () => h.records.filter((r: any) => r.type === 'assistant/message').map((r: any) => [r.data.step, r.data.message.content[0].text]);
    assert.deepEqual(view(), [[1, intro.text], [2, answer.text]]);
    if (outcome !== 'completed') {
      h.update({ received: true, patch: { reset: { ...emptyConversation(), turns: [turn('interrupted', [user, intro, tool]), second] } } });
      assert.deepEqual(view(), [[1, intro.text], [2, answer.text]]);
    }
  }
});

const codexPage = (turns: Turn[], has_more = false) => ({ type: 'turns', provider: 'codex', agent_id: 'main', turns, has_more });
test('Codex reconnect retains every streamed answer across tools, the next question and a cold cache reopen', () => {
  const intro = { ...answer, id: 'first', text: '我先检查记录' };
  const tool = { type: 'commandExecution', id: 'tool', command: 'pwd', status: 'completed' };
  const live = turn('inProgress', [user, intro, tool, answer]);
  let c = reduceFrame(emptyConversation(), codexPage([live]));
  c = reduceFrame(c, { type: 'turn.ended', turn: turn('interrupted', [user, tool]) });
  const next = { ...turn('inProgress', [user]), turn_id: 'next', ordinal: 1 };
  c = reduceFrame(c, { type: 'turn.started', turn: next });
  c = reduceFrame(JSON.parse(JSON.stringify(c)), codexPage([stopped, next]));
  const h = history();
  h.update({ received: true, patch: { reset: c } });
  assert.deepEqual(h.records.filter((r: any) => r.type === 'assistant/message').map((r: any) => r.data.message.content[0].text), [intro.text, answer.text]);
  assert.equal(c.turns.filter(t => t.status === 'running').length, 1);
});

test('a transient empty Codex read and a missing interrupted turn do not erase the visible conversation', () => {
  const next = { ...turn('inProgress', [user]), turn_id: 'next', ordinal: 1 };
  let c = reduceFrame(partial, { type: 'turn.ended', turn: stopped });
  c = reduceFrame(c, codexPage([]));
  assert.equal(c.turns[0]?.items.at(-1)?.text, answer.text);
  c = reduceFrame(c, codexPage([{ ...next, ordinal: 0 }]));
  assert.deepEqual(c.turns.map(t => t.turn_id), ['t', 'next']);
  assert.ok(c.turns[0].ordinal < c.turns[1].ordinal);
  c = reduceFrame(c, codexPage([stopped, next]));
  assert.deepEqual(c.turns.map(t => t.turn_id), ['t', 'next']);
  assert.equal(c.turns[0].items.at(-1)?.text, answer.text);
  c = reduceFrame(c, { type: 'turns.removed', turn_ids: ['t'] });
  assert.deepEqual(c.turns.map(t => t.turn_id), ['next']);
});

test('a new Codex prompt before the stop notification settles the previous partial answer once', () => {
  const next = { ...turn('inProgress', [user]), turn_id: 'next', ordinal: 1 };
  let c = reduceFrame(partial, { type: 'turn.started', turn: next });
  assert.equal(c.turns.filter(t => t.status === 'running').length, 1);
  c = reduceFrame(c, codexPage([turn('completed', [user]), next]));
  assert.equal(c.turns[0].items.at(-1)?.text, answer.text);
  c = reduceFrame(c, { type: 'turn.ended', turn: stopped });
  assert.equal(c.turns[0].items.filter(i => i.type === 'assistant_message').length, 1);
});

test('a sparse Codex stop event does not close the DSH follow stream before the next reply', () => {
  const intro = { ...answer, id: 'intro', text: 'before' };
  const tool = { type: 'commandExecution', id: 'cmd', status: 'completed', command: 'pwd' };
  const h = history(), sync = new ChatSync();
  let c = reduceFrame(emptyConversation(), codexPage([turn('inProgress',[user, intro, tool, answer])]));
  h.update({received:true,patch:sync.next(c)});
  c = reduceFrame(c, {type:'turn.started',turn:{...turn('inProgress',[user]),turn_id:'n',ordinal:1}});
  c = reduceFrame(c, {type:'turn.ended', turn:stopped});
  c = reduceFrame(c, {type:'turn.ended', turn:{...turn('completed',[user,{...answer,text:'after'}]),turn_id:'n',ordinal:1}});
  const events = h.update({received:true,patch:sync.next(c)});
  assert.equal(h.generation,0);
  assert.deepEqual(events.filter((e:any) => e.event?.type === 'assistant/message').map((e:any)=> e.event.data.message.content[0].text),[answer.text,'after']);
});

test('Codex can start another prompt when the reconnect window reset its ordinal to zero', () => {
  const before = { ...stopped, turn_id: 'older', ordinal: 8 };
  const recent = { ...partial.turns[0], ordinal: 9 };
  const c = reduceFrame({...partial, turns:[before, recent]}, codexPage([]));
  const next = reduceFrame(c, {type:'turn.started',turn:{...turn('inProgress',[user]),turn_id:'next'}});
  assert.deepEqual(next.turns.map(t=>t.ordinal),[8,9,10]);
  assert.equal(next.turns[1].outcome,'interrupted');
  assert.equal(next.turns[1].items.at(-1)?.text,answer.text);
});

test('a missing stopped suffix stays between its predecessor and a newer prompt', () => {
  const first = { ...turn('completed', [user]), turn_id: 'first' };
  const last = { ...turn('inProgress', [user]), turn_id: 'last', ordinal: 1 };
  const stoppedText = { ...stopped, items: partial.turns[0].items, ordinal: 1 };
  let c = reduceFrame(emptyConversation(), codexPage([first, stoppedText]));
  c = reduceFrame(c, codexPage([first]));
  assert.deepEqual(c.turns.map(t => t.turn_id), ['first', 't']);
  c = reduceFrame(c, codexPage([first, last]));
  assert.deepEqual(c.turns.map(t => t.turn_id), ['first', 't', 'last']);
  assert.equal(c.turns[1].items.at(-1)?.text, answer.text);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatSync, SnapshotSync, applyChatPatch, applySnapshotPatch, SyncError } from '../src/sync';
import { emptyConversation, reduceFrame, type Conversation } from '@agento/core/kimi';
import type { HubSnapshot } from '@agento/core/hub';

const start = (): Conversation => reduceFrame(emptyConversation(), { type: 'turns', agent_id: 'main', has_more: true, turns: [
  { turn_id: 'a', ordinal: 0, status: 'ended', items: [{ item_id: 'u', type: 'user_message', text: 'hi' }, { item_id: 'r', type: 'assistant_message', text: 'done' }] },
] });
function roundTrip(frames: any[]) {
  const sync = new ChatSync(); let server = start(), phone = applyChatPatch(emptyConversation(), sync.next(server)!);
  const sizes: number[] = [];
  for (const frame of frames) { server = reduceFrame(server, frame); const patch = sync.next(server); if (patch) { sizes.push(JSON.stringify(patch).length); phone = applyChatPatch(phone, patch); } }
  return { server, phone, sizes };
}

test('streaming deltas cross the relay as appended text and rebuild the same conversation', () => {
  const frames: any[] = [{ type: 'turn.started', turn: { turn_id: 'b', ordinal: 1, status: 'running', items: [{ item_id: 'u2', type: 'user_message', text: 'next' }] } }, { type: 'item.started', turn_id: 'b', item: { item_id: 'r2', type: 'assistant_message', text: '' } }];
  for (let n = 0; n < 40; n++) frames.push({ type: 'item.delta', turn_id: 'b', item_id: 'r2', field: 'text', delta: '流式片段' + n });
  frames.push({ type: 'context', context_tokens: 10, max_context_tokens: 100 }, { type: 'turn.diff', turn_id: 'b', diff: 'diff --git a/x b/x' }, { type: 'turn.ended', turn: { turn_id: 'b', ordinal: 1, status: 'ended', items: [] } });
  const { server, phone, sizes } = roundTrip(frames);
  assert.deepEqual(phone, server);
  assert.ok(Math.max(...sizes.slice(3, 40)) < 120, 'delta patches carry only the appended text');
});

test('unchanged finished turns keep identity on the phone; replaced items and removed turns sync exactly', () => {
  const sync = new ChatSync(); let server = start(); let phone = applyChatPatch(emptyConversation(), sync.next(server)!);
  const finished = phone.turns[0];
  server = reduceFrame(server, { type: 'turn.started', turn: { turn_id: 'b', ordinal: 1, status: 'running', items: [{ item_id: 't', type: 'tool_call', name: 'Bash', status: 'running', input: { command: 'ls' } }] } });
  phone = applyChatPatch(phone, sync.next(server)!); assert.equal(phone.turns[0], finished);
  server = reduceFrame(server, { type: 'item.ended', turn_id: 'b', item: { item_id: 't', type: 'tool_call', name: 'Bash', status: 'ended', input: { command: 'ls' }, output: 'a\nb' } });
  phone = applyChatPatch(phone, sync.next(server)!); assert.deepEqual(phone, server);
  server = reduceFrame(server, { type: 'interaction', interaction_id: 'q', kind: 'approval', status: 'pending', request: {} });
  phone = applyChatPatch(phone, sync.next(server)!); assert.equal(phone.interactions.length, 1);
  server = reduceFrame(server, { type: 'turns.removed', turn_ids: ['a'] });
  phone = applyChatPatch(phone, sync.next(server)!); assert.deepEqual(phone, server);
  assert.equal(sync.next(server), null);
});

test('a phone that missed the base snapshot asks for a full resend instead of guessing', () => {
  const sync = new ChatSync(); let server = start(); sync.next(server);
  server = reduceFrame(server, { type: 'item.delta', turn_id: 'a', item_id: 'r', field: 'text', delta: '!' });
  server = { ...server, turns: server.turns.map(t => ({ ...t, status: 'running' })) };
  assert.throws(() => applyChatPatch(emptyConversation(), sync.next(server)!), SyncError);
  sync.reset(); assert.ok('reset' in sync.next(server)!);
});

test('session lists send only changed rows', () => {
  const row = (id: string, title = id) => ({ id, title, remoteId: id, provider: 'kimi' as const, deviceId: 'd', preview: '', cwd: '/p', updatedAt: '2026-12-01T00:00:0' + id.length + 'Z', isRunning: false, needsAttention: false, cached: false });
  const snap = (rows: ReturnType<typeof row>[]): HubSnapshot => ({ accounts: [], devices: [], sessions: rows, hasMore: false, refreshing: false });
  const sync = new SnapshotSync(); let phone = applySnapshotPatch(snap([]), sync.next(snap([row('a'), row('bb')]))!);
  const patch = sync.next(snap([row('a', 'renamed'), row('ccc')]))!;
  assert.deepEqual(patch, { upsert: [row('a', 'renamed'), row('ccc')], remove: ['bb'] });
  phone = applySnapshotPatch(phone, patch); assert.deepEqual(phone.sessions.map(s => s.id), ['ccc', 'a']);
  assert.equal(sync.next(snap([row('a', 'renamed'), row('ccc')])), null);
});

test('negotiated item patches add, move and remove tools without repeating their output', () => {
  const sync = new ChatSync(true), legacy = new ChatSync();
  let c = start();
  const big = { item_id: 'large', type: 'tool_call', status: 'ended', output: 'x'.repeat(200 * 1024) };
  const next = { item_id: 'new', type: 'assistant_message', text: 'one' };
  c.turns[0].items.push(big);
  let remote = applyChatPatch(emptyConversation(), structuredClone(sync.next(c)!));
  legacy.next(c);
  const old = remote.turns[0].items.at(-1);
  for (const items of [[...c.turns[0].items, next], [next, big], [big, { ...next, text: 'one two' }], []]) {
    c = { ...c, turns: [{ ...c.turns[0], items }] };
    const patch = structuredClone(sync.next(c)!);
    assert.ok(JSON.stringify(patch).length < 300);
    remote = applyChatPatch(remote, patch);
    assert.deepEqual(remote, c);
    if (items.length) assert.equal(remote.turns[0].items.find(i => i.item_id === 'large'), old);
    assert.ok((legacy.next(c) as any).turns[0].turn);
  }
});

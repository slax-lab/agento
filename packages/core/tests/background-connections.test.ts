import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundConnections } from '../src/background-connections';
import { ConversationPool } from '../src/conversation-pool';
import { noCapabilities, type ChatAgent } from '../src/agent';
import type { HubDevice } from '../src/hub';
import { emptyConversation } from '../src/kimi';

const device = (id: string, overrides = {}): HubDevice => ({ id, remoteId: id, name: id, provider: 'codex', status: 'online', access: 'ready', loading: false, ...overrides });
test('Background device subscriptions start without selecting a chat and are shared until revoked', () => {
  const opened: any[] = [], closed: string[] = [], events: any[] = [];
  const client = { watch(d: string, session: string | undefined, frame: any, status: any) { opened.push({ d, session, frame }); status('已连接'); return () => closed.push(d); } } as unknown as ChatAgent;
  const keeper = new BackgroundConnections(() => client, (d, f) => events.push([d.id, f]));
  const devices = [device('a'), device('b', { provider: 'kimi' }), device('unpaired', { access: 'pairing-required' }), device('off', { status: 'offline' }), device('local', { provider: 'claude' })];
  keeper.reconcile(devices); keeper.reconcile(devices);
  assert.deepEqual(opened.map(x => [x.d, x.session]), [['a', undefined], ['b', undefined]]);
  assert.ok(keeper.snapshot().every(x => x.status === '已连接'));
  keeper.reconcile([devices[1]]); opened[0].frame({ type: 'session' });
  assert.deepEqual(closed, ['a']); assert.equal(events.length, 0);
  keeper.closeAll(); assert.deepEqual(closed, ['a', 'b']);
});
test('Cache hydrates while disconnected, never enables sending, and live snapshots replace it', async () => {
  let receive: any, status: any, closed = 0;
  const client = { watch(_d: string, _s: string, f: any, s: any) { receive = f; status = s; return () => closed++; } } as unknown as ChatAgent;
  const pool = new ConversationPool(() => {}, 1), entry = pool.open('a', client, 'd', 'a', '/');
  pool.hydrate('a', { capabilities: noCapabilities(), conversation: { ...emptyConversation(), turns: [{ turn_id: 'old', ordinal: 0, items: [] }], interactions: [{ interaction_id: 'stale' }] } });
  assert.equal(entry.conversation.turns[0].turn_id, 'old'); assert.deepEqual(entry.conversation.interactions, []); assert.equal(entry.loaded, false);
  const ready = pool.ready(entry, 1000);
  receive({ type: 'turns', turns: [], has_more: false }); status('已连接');
  await ready; assert.deepEqual(entry.conversation.turns, []);
  pool.hydrate('a', { capabilities: noCapabilities(), conversation: { ...emptyConversation(), turns: [{ turn_id: 'stale', ordinal: 0, items: [] }] } });
  assert.deepEqual(entry.conversation.turns, []);
  const stop = pool.observe('a', () => {}); pool.open('b', client, 'd', 'b', '/'); assert.equal(pool.get('a'), entry);
  stop(); pool.closeAll(); assert.equal(closed, 2);
});

test('Late disk history keeps live model, sandbox, locks and pending approvals intact', () => {
  const client = {
    watch(_d: string, _s: string, update: any) {
      update({ type: 'model', model: 'real', permission: 'read-only' });
      update({ type: 'read_only', reason: 'busy' });
      return () => {};
    },
  } as unknown as ChatAgent;
  const pool = new ConversationPool(() => {});
  const entry = pool.open('a', client, 'd', 'a', '/');
  entry.conversation.interactions = [{ interaction_id: 'current' }];
  pool.hydrate('a', {
    capabilities: { ...noCapabilities(), goal: true },
    conversation: {
      ...emptyConversation(),
      turns: [{ turn_id: 'old', ordinal: 0, items: [] }],
      model: 'stale', permission: 'full', interactions: [{ interaction_id: 'stale' }],
    },
  });
  assert.equal(entry.conversation.turns[0].turn_id, 'old');
  assert.equal(entry.conversation.model, 'real');
  assert.equal(entry.conversation.permission, 'read-only');
  assert.equal(entry.conversation.interactions[0].interaction_id, 'current');
  assert.equal(entry.capabilities.readOnly, 'busy');
  assert.ok(!entry.capabilities.goal);
  pool.closeAll();
});

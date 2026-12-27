import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { apply as bindGateway } from '../src/gateway.mjs';
import { SessionSource } from '../src/host.mjs';
import { sessionId } from '../src/history.mjs';

const row = { id: 'peer/session', deviceId: 'paired', provider: 'relay', sourceProvider: 'codex',
  title: 'Forwarded', cwd: '/test', updatedAt: '2026-12-11T12:00:00Z' };
const device = { id: 'paired', provider: 'relay', access: 'ready', status: 'online', name: 'Peer' };
const id = sessionId(row.id);
const content = [{ type: 'text', text: 'private queue' }];
async function sample<T>(delivery: Promise<IteratorResult<T, void>>) {
  const next = await delivery;
  assert.ok(!next.done);
  return next.value;
}

async function fixture(t: TestContext) {
  const calls: string[] = [];
  let emit!: (kind: string, data: object) => void;
  const index = { devices: [device], sessions: [{ ...row, isRunning: true }] };
  const source = new SessionSource({ emit() {} }, ((event: typeof emit) => {
    emit = event;
    return { close() {}, async call(method: string) {
      calls.push(method);
      if (method === 'index') return index;
    } };
  }) as any);
  t.after(() => source.close());
  await source.start();
  const queue = () => source.write('prompt', { sessionId: id, requestId: 'rpc', content });
  return { source, states: source.states, queue, calls, emit };
}

test('passive DSH state uses the local inbox, including edits, and does not start a writer', async t => {
  const { source, states, queue, calls } = await fixture(t);
  const abort = new AbortController();
  const stream = states.observe(id, abort.signal);
  assert.deepEqual((await stream.next()).value, {
    active: true, running: true, cursor: -1, queue: [], pendingInput: [],
  });
  await queue();
  const queued = { id: 'agent-connect-queued-rpc', placement: 'queued', rpcId: 'rpc', content };
  assert.deepEqual((await sample(stream.next())).queue, [queued]);
  assert.deepEqual((await states.read(id, abort.signal)).queue, [queued]);
  const edited = [{ type: 'text', text: 'edited' }];
  await source.updateQueue({ sessionId: id, itemId: queued.id, action: { kind: 'edit', content: edited } });
  assert.deepEqual((await sample(stream.next())).queue, [{ ...queued, content: edited }]);
  source.updateIndex({ devices: [{ ...device, status: 'offline' }], sessions: [row] });
  assert.deepEqual((await stream.next()).value, {
    active: true, running: false, cursor: -1, pendingInput: [], queue: [{ ...queued, content: edited }],
  });
  await source.updateQueue({ sessionId: id, itemId: queued.id, action: { kind: 'remove' } });
  assert.deepEqual((await stream.next()).value, {
    active: false, running: false, cursor: -1, pendingInput: [], queue: null,
  });
  assert.deepEqual(calls, ['boot', 'index']);
  const pending = stream.next();
  abort.abort();
  assert.equal((await pending).done, true);
  assert.equal(states.listeners.size, 0);
});

test('forwarded DSH state tracks the journal cursor, native queue and pending input categories', async t => {
  const { source, states, emit } = await fixture(t);
  const lease = source.acquire(id);
  await lease.thread.watch;
  const stream = states.observe(id, new AbortController().signal);
  await stream.next();
  const chat = (status: string, approvals: object[]) => emit('dshChat', {
    key: row.id, live: true, received: true, features: { approvals },
    patch: { reset: { turns: [{ ordinal: 1, turn_id: 'one', status,
      items: [{ type: 'user_message', item_id: 'a', text: 'message' }] }], interactions: [] } },
  });
  chat('running', [{ kind: 'approval', request: { secret: true } }, { kind: 'approval' }, { kind: 'question' }]);
  const first = await sample(stream.next());
  assert.deepEqual(first.pendingInput, ['approval', 'question']);
  assert.equal(first.cursor, lease.thread.history.cursor);
  assert.ok(first.cursor >= 0);
  lease.thread.mirror.rows = [{ itemId: 'ac-native-a', placement: 'steering', requestId: 'upstream', text: 'more' }];
  source.publishInbox(id);
  assert.deepEqual((await sample(stream.next())).queue, [
    { id: 'ac-native-a', placement: 'steering', rpcId: 'upstream', content: [{ type: 'text', text: 'more' }] },
  ]);
  chat('ended', []);
  const final = await sample(stream.next());
  assert.equal(final.running, false);
  assert.deepEqual(final.pendingInput, []);
  assert.equal(final.cursor, lease.thread.history.cursor);
  const pending = stream.next();
  await stream.return();
  assert.equal((await pending).done, true);
  assert.equal(states.listeners.size, 0);
  lease.done();
});

test('DSH state observers are scoped, coalesced and disposed on removal and shutdown', async t => {
  const { source, states } = await fixture(t);
  const first = states.observe(id, new AbortController().signal);
  const second = states.observe(id, new AbortController().signal);
  await Promise.all([first.next(), second.next()]);
  const pending = first.next();
  source.updateIndex({ devices: [device], sessions: [{ ...row, isRunning: true }, { ...row, id: 'other' }] });
  await new Promise(resolve => setImmediate(resolve));
  source.updateIndex({ devices: [device], sessions: [{ ...row, needsAttention: true, pendingKind: 'question' }] });
  assert.deepEqual((await sample(pending)).pendingInput, ['question']);
  const removed = first.next();
  source.updateIndex({ devices: [], sessions: [] });
  assert.equal((await removed).done, true);
  assert.equal((await second.next()).done, true);
  assert.equal(states.listeners.size, 0);
  source.discovered = true;
  await assert.rejects(states.read(id, new AbortController().signal), { code: 'session/not-found' });
  source.updateIndex({ devices: [device], sessions: [row] });
  const third = states.observe(id, new AbortController().signal);
  await third.next();
  source.close();
  assert.equal(states.listeners.size, 0);
  assert.equal((await third.next()).done, true);
});

test('guest DSH state and observeState never expose imported queues via the owner gateway', async t => {
  const { states, queue } = await fixture(t);
  await queue();
  class Controller {
    constructor(readonly kind = 'owner') {}
    ctx = { extend: ({ invocation }: any) => ({ get: () => new Controller(invocation.peer.principal.kind) }) };
    state() { return this.kind; }
    async *observeState() { yield this.kind; }
  }
  const services = new Map<string, any>();
  bindGateway({
    agentConnect: { changes: {}, files: {},
      session: { native: new Controller(), routes: {
        state: (_original: unknown, request: any, signal: AbortSignal) => states.read(request.sessionId, signal),
        observeState: (_original: unknown, request: any, signal: AbortSignal) => states.observe(request.sessionId, signal),
      } },
      workspace: { native: new Controller(), routes: {} },
    },
    provide: (key: string, value: unknown) => services.set(key, value),
  });
  for (const kind of ['owner', 'guest', 'viewer']) {
    const endpoint = Object.create(services.get('sessionController'));
    endpoint.ctx = { invocation: { peer: { principal: { kind } } } };
    const args = [{ sessionId: id }, new AbortController().signal];
    const sample = await endpoint.state(...args);
    const stream = endpoint.observeState(...args);
    const first = await stream.next();
    assert.deepEqual(sample, first.value);
    if (kind === 'owner') assert.deepEqual(sample.queue[0].content, content);
    else assert.equal(sample, kind);
    await stream.return();
    assert.equal(states.listeners.size, 0);
  }
});

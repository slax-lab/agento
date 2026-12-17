import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeTurns } from '../src/native-rewind.mjs';
import { runTool } from '../src/studio.mjs';

function fixture() {
  const events: any[] = [];
  function append(type: string, data: any = {}) { events.push({ type, data, seq: events.length }); }
  function message(id: string, kind = 'user') {
    append('user/message', { id, source: { kind }, content: [{ type: 'text', text: id }, { type: 'image' }] });
  }
  append('model/selection');
  append('agent/inbox/spliced');
  append('turn/start', { turn: 1 });
  message('system', 'runtime-context');
  message('one');
  message('steer');
  append('turn/end');
  append('session/title');
  append('agent/inbox/spliced');
  append('agent/inbox/spliced');
  append('turn/start', { turn: 2 });
  message('two');
  append('turn/end');
  append('turn/start', { turn: 3 });
  message('three');
  append('turn/end');
  const calls: string[] = [];
  let disposed = 0;
  const selection = { provider: 'deepseek', model: 'flash', reasoningEffort: 'high' };
  const makeAgent = () => ({
    status: 'idle', session: { seq: 0 },
    model: { current: () => selection, select: (s: any) => assert.deepEqual(s, selection) },
    inbox: { nextTurn: [] as string[], nextStep: [] as string[], clear: () => calls.push('clear') },
  });
  const original = makeAgent(), child = makeAgent();
  original.session.seq = events.length;
  const workspace = { id: 'ws', sessionIds: ['source'], attachSession: async () => { calls.push('attached'); } };
  const registry = {
    archivedSessionIds: [] as string[], pinnedSessionIds: ['source'], list: () => [workspace],
    archiveSession: async (id: string) => { registry.archivedSessionIds.push(id); },
    pinSession: async (id: string) => { registry.pinnedSessionIds.push(id); },
  };
  const header = { id: 'source', origin: 'rewind', cwd: '/project' };
  const query = { observeSession: async () => ({
    header, cursor: events.length - 1, projections: { values: { title: 'Project', agentPreset: 'main' } },
    data: {
      readEvents: async () => events,
      fork: async (id: string, options: any) => {
        assert.deepEqual(options.meta, { origin: 'rewind', parentSession: 'source', agentPreset: 'main' });
        calls.push('cut-' + options.at);
        return { id };
      },
    },
    [Symbol.dispose]() { disposed++; },
  }) };
  const ctx = {
    workspaceRegistry: registry, get: () => query,
    agents: {
      get: (id: string) => id === 'source' ? original : child,
      createFromData: async (_data: unknown, options: any) => { await options.setup({}, child); },
    },
    sessionController: {
      agents: { composeAgent: async (agentPreset: string) => ({ agentPreset, setup: () => calls.push('setup') }) },
      create: async (args: any) => {
        assert.deepEqual(args, { workspaceId: 'ws', agentPreset: 'main' });
        calls.push('empty');
        return { sessionId: 'new' };
      },
      rename: async () => { calls.push('title'); return { seq: child.session.seq++ }; },
    },
  };
  const source = { ctx, rows: new Map(), rewinding: new Set<string>(), localIds: new Set(['source']) };
  const request = (action: string, messageId = 'two', extra = {}) =>
    runTool(source, { action, sessionId: 'source', messageId, ...extra });
  const apply = (revision: string, id = 'two') => request('rollback', id, { revision, confirm: 'source' });
  return { request, apply, events, original, registry, calls, header, workspace, source, disposed: () => disposed };
}

test('native rewind keeps the previous closed prefix, cancels inherited input and transfers the pin', async () => {
  const f = fixture();
  assert.deepEqual(nativeTurns(f.events).turns.map(t => [t.id, t.boundary]), [['one', -1], ['two', 7], ['three', 12]]);
  const list = await f.request('transcript');
  assert.deepEqual(list.items.map((i: any) => i.text), ['one', 'two', 'three']);
  const preview = await f.request('rewindPreview');
  assert.equal(preview.count, 2);
  assert.equal(preview.attachments, true);
  assert.deepEqual(f.calls, []);
  const { childId } = await f.apply(preview.revision);
  assert.deepEqual(f.calls, ['cut-7', 'clear', 'setup', 'attached', 'title']);
  assert.deepEqual(f.registry.archivedSessionIds, ['source']);
  assert.equal(f.registry.pinnedSessionIds.at(-1), childId);
  assert.equal(f.disposed(), 3);
});

test('first native turn opens an empty conversation under the same workspace and preset', async () => {
  const f = fixture();
  const preview = await f.request('rewindPreview', 'one');
  assert.equal(preview.count, 3);
  assert.equal((await f.apply(preview.revision, 'one')).childId, 'new');
  assert.deepEqual(f.calls, ['empty', 'title']);
});

test('native rewind refuses stale, repeated, forged and unsafe requests', async () => {
  const f = fixture();
  const { revision } = await f.request('rewindPreview');
  await assert.rejects(f.request('rollback'), /确认/);
  await assert.rejects(f.apply(revision, 'one'), /变化/);
  await assert.rejects(f.request('rewindPreview', 'system'), /第一条/);
  await assert.rejects(f.request('rewindPreview', 'steer'), /第一条/);
  f.source.rewinding.add('source');
  await assert.rejects(f.apply(revision), /正在撤回/);
  f.source.rewinding.clear();
  f.original.status = 'running';
  await assert.rejects(f.apply(revision), /任务/);
  f.original.status = 'idle';
  f.original.inbox.nextTurn.push('pending');
  await assert.rejects(f.apply(revision), /排队/);
  f.original.inbox.nextTurn.pop();
  f.events.push({ type: 'session/title', seq: f.events.length });
  await assert.rejects(f.apply(revision), /变化/);
  for (const kind of ['side', 'subagent']) {
    f.header.origin = kind;
    await assert.rejects(f.request('rewindPreview'), /主会话/);
  }
  f.source.localIds.clear();
  await assert.rejects(f.apply(revision), /打开/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.source.rewinding.size, 0);
});

test('native rewind retains the original if another client writes during fork or workspace attachment fails', async () => {
  for (const failed of [true, false]) {
    const f = fixture();
    f.workspace.attachSession = async () => {
      if (failed) throw Error('attach failed');
      f.original.session.seq++;
    };
    const { revision } = await f.request('rewindPreview');
    await assert.rejects(f.apply(revision), /原会话已保留/);
    assert.equal(f.registry.archivedSessionIds.includes('source'), false);
    assert.equal(f.source.rewinding.size, 0);
  }
});

test('native rewind keeps the new conversation in the folder without moving the archived original', async () => {
  const f = fixture();
  const edits: object[] = [];
  Object.assign(f.source, {
    preferences: {
      state: { folders: [{ id: 'personal', members: ['source'] }] },
      edit: async (input: object) => edits.push(input),
    },
    invalidateGroups() { f.calls.push('refresh'); },
  });
  const { childId } = await f.apply((await f.request('rewindPreview')).revision);
  assert.deepEqual(edits, [{ action: 'move', id: 'personal', sessionId: childId }]);
  assert.equal(f.calls.at(-1), 'refresh');
  assert.equal(f.registry.pinnedSessionIds.at(-1), childId);
});

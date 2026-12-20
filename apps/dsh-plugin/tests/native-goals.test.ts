import assert from 'node:assert/strict';
import test from 'node:test';
import { HermesControls, hermesTurns } from '../src/runtime/hermes-controls';
import { desktopAction, desktopCapabilities } from '../src/runtime/desktop-actions';
import { ClaudeClient } from '@agento/core/claude';
import { qwenRecords } from '@agento/core/qwen-controls';
import type { ProcessTransport } from '@agento/core/stdio';

function gateway() {
  const pairs = [['/goal'], ['/undo']];
  const catalog = {
    canon: { '/goal': '/goal', '/undo': '/undo' },
    pairs,
    categories: [{ name: 'Session', pairs }],
  };
  let rows = ['a', 'b', 'c'].flatMap((text) => [
    { role: 'user', text },
    { role: 'assistant', text: 'response' },
  ]);
  let count = rows.length;
  const sent: any[] = [];
  const api = {
    async rpc(method: string, p: any) {
      if (method === 'commands.catalog') return catalog;
      if (method === 'session.history') return { messages: rows };
      if (method === 'session.active_list')
        return { sessions: [{ id: 'live', session_key: 'saved', message_count: count }] };
      assert.equal(method, 'command.dispatch');
      assert.equal(p.session_id, 'live');
      sent.push(p);
      if (p.name === 'undo') {
        const target = rows.length - Number(p.arg) * 2,
          message = rows[target].text;
        rows = rows.slice(0, target);
        count = rows.length;
        return { type: 'prefill', message };
      }
      assert.equal(p.name, 'goal');
      if (p.arg === 'status') return { type: 'exec', output: '⊙ Goal (active, 2/20 turns): A\nB' };
      return { type: 'send', message: p.arg };
    },
  };
  return {
    api,
    sent,
    pairs,
    ids: () => hermesTurns(rows).map((t) => t.turn_id),
    inherit() {
      count -= 2;
    },
  };
}

test('Hermes binds commands to the live session, observes goal state and checks shadowing before dispatch', async () => {
  const h = gateway(),
    client = await HermesControls.discover(h.api);
  assert.deepEqual(client.flags, { goal: true, rollback: true });
  assert.deepEqual(await client.update('live', 'setGoal', 'A\nB'), {
    objective: 'A\nB',
    turns_used: 2,
    status: 'active',
  });
  assert.deepEqual(
    h.sent.map((p) => p.arg),
    ['A\nB', 'status'],
  );
  await assert.rejects(client.start('live', 'clear'), /保留/);
  h.pairs.push(['/goal']);
  await assert.rejects(client.start('live', 'test'), /原生/);
  assert.equal(h.sent.length, 2);
});
test('Hermes native multi-turn undo checks the tail, session and live count and never uses volatile session.undo', async () => {
  const h = gateway(),
    client = await HermesControls.discover(h.api);
  const [first, second, tail] = h.ids();
  await assert.rejects(
    client.rewind('saved', 'live', second, first, () => false),
    /变化/,
  );
  await assert.rejects(
    client.rewind('saved', 'live', second, tail, () => true),
    /变化/,
  );
  await assert.rejects(
    client.rewind('other', 'live', second, tail, () => false),
    /变化/,
  );
  assert.equal(h.sent.length, 0);
  const task = client.rewind('saved', 'live', second, tail, () => false);
  assert.throws(() => client.assertIdle('saved'), /稍后/);
  await task;
  assert.deepEqual(h.sent, [{ session_id: 'live', name: 'undo', arg: '2' }]);
  assert.deepEqual(h.ids(), [first]);
  h.inherit();
  await assert.rejects(
    client.rewind('saved', 'live', first, first, () => false),
    /不完整/,
  );
  assert.equal(h.sent.length, 1);
});

test('Qwen Goal and compression use native commands, state and workflows survive forwarding', async () => {
  const sent: any[] = [],
    frames: any[] = [];
  let serial = 0,
    enabled = false;
  const process: ProcessTransport = {
    close() {},
    async write(m) {
      if (m.type === 'user') {
        sent.push(m.message.content[0].text);
        return;
      }
      const r = m.request;
      if (r.subtype === 'set_workflow_mode') enabled = r.enabled;
      const response = {
        capabilities: { can_get_workflow_mode: true, can_set_workflow_mode: true, can_get_usage_info: true },
        commands: ['goal', 'compress', 'review'],
        available: true,
        effective: enabled,
      };
      queueMicrotask(() =>
        process.onMessage?.({
          type: 'control_response',
          response: { request_id: m.request_id, subtype: 'success', response },
        }),
      );
    },
  };
  const client = new ClaudeClient({
    qwen: true,
    available: async () => true,
    sessions: async () => [],
    history: async () => [],
    uuid: () => String(++serial),
    process: async () => process,
  });
  const row = await client.createSession('localhost', '/tmp');
  const stop = client.watch(
    'localhost',
    row.id,
    (f) => frames.push(f),
    () => {},
  );
  try {
    const caps = await client.capabilities('localhost', row.id);
    assert.equal(caps.goal, true);
    assert.equal(caps.compact, true);
    assert.equal((await client.deviceOptions()).goal, true);
    const hostRow = { remoteId: row.id, provider: 'qwen-local', cwd: '/tmp' } as any;
    const remote = desktopCapabilities(client, hostRow, caps);
    assert.ok(remote.nativeActions.includes('dailyUsage'));
    assert.ok(remote.nativeActions.includes('workflow'));
    const run = desktopAction('native')!;
    assert.deepEqual(
      await run(
        { row: hostRow, api: client, command: async () => {} },
        { request: { op: 'enableWorkflow' } },
      ),
      { enabled: true, available: true },
    );
    await client.send('localhost', row.id, 'clear', 'm', { goal: 'clear' });
    const snapshot = { v: 2, goal: { goalId: 'G', objective: 'clear', status: 'active', turnCount: 2 } };
    const event = {
      type: 'stream_event',
      session_id: row.id,
      event: { type: 'goal_state', goal_state: snapshot },
    };
    process.onMessage?.({ ...event, session_id: 'different' });
    assert.equal(frames.filter((f) => f.type === 'goal').length, 0);
    process.onMessage?.(event);
    assert.equal(frames.find((f) => f.type === 'goal')?.goal.turns_used, 2);
    process.onMessage?.({ type: 'result', session_id: row.id, is_error: false });
    await client.compact('localhost', row.id, 'summary');
    assert.deepEqual(sent, ['/goal set clear', '/compress summary']);
  } finally {
    stop();
    client.suspend();
  }
});
test('Qwen internal goal prompts never replace the objective in project titles and history', () => {
  const snapshot = { v: 2, goal: { goalId: 'g', objective: 'Review release' } };
  const user = {
    sessionId: 's',
    type: 'user',
    subtype: 'goal_runtime',
    goalContext: { goalId: 'g' },
    message: { parts: [{ text: 'INTERNAL' }] },
  };
  const items = qwenRecords(
    [
      { sessionId: 's', type: 'system', subtype: 'goal_state', systemPayload: { snapshot } },
      user,
      user,
      { ...user, sessionId: 'other' },
    ],
    's',
  );
  assert.equal(items.length, 2);
  assert.equal(items[1].message.parts[0].text, 'Review release');
  assert.ok(!JSON.stringify(items).includes('INTERNAL'));
});

test('Claude built-in goal and compact are negotiated separately from project slash skills', async () => {
  const sent: string[] = [],
    frames: any[] = [];
  let serial = 0;
  const process: ProcessTransport = {
    close() {},
    async write(m) {
      if (m.type === 'user') {
        sent.push(m.message.content[0].text);
        return;
      }
      const response = {
        commands: [{ name: 'goal', builtin: true }, { name: 'compact', builtin: true }, { name: 'docs' }],
      };
      queueMicrotask(() =>
        process.onMessage?.({
          type: 'control_response',
          response: { request_id: m.request_id, subtype: 'success', response },
        }),
      );
    },
  };
  const client = new ClaudeClient({
    available: async () => true,
    catalogCwd: () => '/tmp',
    sessions: async () => [],
    history: async () => [],
    uuid: () => String(++serial),
    process: async (_cwd, args) => {
      assert.ok(!args.includes('--disable-slash-commands'));
      return process;
    },
  });
  try {
    assert.equal((await client.deviceOptions()).goal, true);
    const row = await client.createSession('localhost', '/project');
    const stop = client.watch(
      'localhost',
      row.id,
      (f) => frames.push(f),
      () => {},
    );
    const caps = await client.capabilities('localhost', row.id);
    assert.equal(caps.goal, true);
    assert.equal(caps.compact, true);
    assert.deepEqual(
      caps.skills.map((s) => s.name),
      ['docs'],
    );
    await client.send('localhost', row.id, 'ship', 'm', { goal: 'ship' });
    const send = (m: any) => process.onMessage?.({ session_id: row.id, ...m });
    const goals = () => frames.filter((f) => f.type === 'goal');
    send({ type: 'active_goal', session_id: 'other', value: { condition: 'wrong' } });
    send({ type: 'active_goal', parent_tool_use_id: 'child', value: { condition: 'child' } });
    assert.equal(goals().length, 0);
    send({
      type: 'assistant',
      local_command_run: { command: 'goal', args: 'ship' },
      local_command_source: '<local-command-stdout>Goal set: ship</local-command-stdout>',
      message: { model: '<synthetic>' },
    });
    assert.equal(goals().at(-1).goal.objective, 'ship');
    send({ type: 'active_goal', value: { condition: 'ship', iterations: 2 } });
    assert.equal(goals().at(-1).goal.turns_used, 2);
    send({ type: 'active_goal', value: null });
    assert.equal(goals().at(-1).goal, null);
    send({ type: 'result', is_error: false });
    await client.compact('localhost', row.id, 'preserve tests');
    assert.deepEqual(sent, ['/goal ship', '/compact preserve tests']);
    stop();
  } finally {
    client.suspend();
  }
});

test('Claude resume keeps goal markers, strips internal instructions and displays the original command', async () => {
  const { transcriptMessage } = await import('../src/runtime/claude-transcript.mjs');
  const { claudeGoal } = await import('@agento/core/claude-controls');
  const status = {
    type: 'attachment',
    attachment: { type: 'goal_status', condition: 'ship', sentinel: true, met: false },
  };
  assert.equal(claudeGoal(transcriptMessage(status))?.goal?.objective, 'ship');
  status.attachment.met = true;
  assert.equal(claudeGoal(transcriptMessage(status))?.goal, null);
  assert.equal(
    transcriptMessage({
      type: 'user',
      isMeta: true,
      message: { content: 'A session-scoped Stop hook is now active with condition: "ship".' },
    }),
    undefined,
  );
  assert.equal(
    transcriptMessage({
      type: 'user',
      message: {
        content:
          '<command-name>/goal</command-name>\n <command-message>goal</command-message>\n <command-args>ship</command-args>',
      },
    }).message.content,
    '/goal ship',
  );
});

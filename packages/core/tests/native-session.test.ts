import test from 'node:test';
import assert from 'node:assert/strict';
import { codexNative, kimiActions, kimiNative } from '../src/session-native';
import { emptyConversation, reduceFrame } from '../src/kimi';
import { DecodeClock } from '../src/decode-clock';

const prefix = '/api/v1/sessions/{session_id}';
const schema = {
  paths: {
    [prefix + '/profile']: {
      post: {
        requestBody: {
          content: {
            'application/json': {
              schema: {
                properties: {
                  agent_config: {
                    properties: { plan_mode: {}, swarm_mode: {}, goal_objective: {}, goal_control: {} },
                  },
                },
              },
            },
          },
        },
      },
    },
    [prefix + '/prompts']: { get: {} },
    [prefix + '/prompts/{tail}']: { post: {} },
    [prefix + '/file-history/changes']: { get: {} },
    [prefix + '/file-history/content']: { get: {} },
    [prefix + ':wait']: { post: {} },
    [prefix + ':continue']: { post: {} },
  },
};

test('KAP controls use profile, refuse unsupported keys and ignore stale profile acknowledgements', async () => {
  const send = async (path: string, data: any) => {
    assert.equal(path, '/api/v1/sessions/a%2Fb/profile');
    assert.deepEqual(data, { agent_config: { plan_mode: true, swarm_mode: false } });
    return { session: { id: 'a/b' }, agent: { plan_mode: true, profile_revision: 9 } };
  };
  const agent = await kimiNative(schema, send, 'a/b', {
    op: 'configure',
    options: { plan: true, swarm: false },
  });
  const state = reduceFrame(emptyConversation(), { type: 'agent', agent_id: 'main', ...agent });
  assert.equal(
    reduceFrame(state, { type: 'agent', agent_id: 'main', profile_revision: 8, plan_mode: false }).planMode,
    true,
  );
  await assert.rejects(kimiNative(schema, send, 'a/b', { op: 'configure', options: { tower: true } }));
  assert.ok(!kimiActions(schema).includes('reload'));
});

test('KAP file snapshots are bounded to paths returned for the selected turn', async () => {
  const calls: string[] = [];
  const read = async (path: string) => {
    calls.push(path);
    return { changes: [{ path: 'a #1.ts' }] };
  };
  await assert.rejects(kimiNative(schema, read, 's', { op: 'file', path: '../x', turn: 4 }));
  assert.equal(calls.length, 1);
  await kimiNative(schema, read, 's', { op: 'file', path: 'a #1.ts', turn: 4, phase: 'start' });
  assert.equal(
    calls.at(-1),
    '/api/v1/sessions/s/file-history/content?turn_number=4&path=a%20%231.ts&phase=start',
  );
});

test('KAP recovery checks origin, cancellation and queue before continuing the exact turn', async () => {
  let busy = false,
    cancelled = false,
    continued = 0;
  const call = async (path: string) => {
    if (path.endsWith(':wait'))
      return { session: { id: 's', activity: 'idle', last_turn_outcome: 'interrupted' } };
    if (path.endsWith('page_size=1'))
      return {
        turns: [
          {
            turn_id: 't',
            status: 'ended',
            outcome: 'interrupted',
            end_reason: cancelled ? 'user_cancelled' : 'aborted',
            items: [{ type: 'user_message', prompt_ids: ['msg'] }],
          },
        ],
      };
    if (path.endsWith('prompts')) return { queued: busy ? [{}] : [] };
    if (path.endsWith(':continue')) {
      continued++;
      return { continued: true };
    }
    throw Error(path);
  };
  const invoke = (op: string, id: string) => kimiNative(schema, call, 's', { op, id });
  assert.deepEqual(await invoke('recovery', 'other'), {});
  assert.deepEqual(await invoke('recovery', 'msg'), { turn: 't' });
  cancelled = true;
  assert.deepEqual(await invoke('recovery', 'msg'), {});
  cancelled = false;
  busy = true;
  await assert.rejects(invoke('continue', 't'));
  busy = false;
  await assert.rejects(invoke('continue', 'other'));
  assert.equal(continued, 0);
  await invoke('continue', 't');
  assert.equal(continued, 1);
});

test('Codex discovery reads only and queue operations preserve client identity and attachment boundaries', async () => {
  const log: string[] = [];
  const call = async (method: string, args: any) => {
    log.push(method);
    if (method === 'thread/realtime/listVoices') throw Error('unknown method');
    if (method === 'thread/queue/list')
      return { data: [{ id: 'q', clientUserMessageId: 'origin', input: [{ type: 'image' }] }] };
    if (method === 'thread/queue/update') assert.equal(args.queuedSubmissionId, 'q');
    return { data: [] };
  };
  const result = await codexNative(call, 'sid', '/p', { op: 'discover' });
  assert.ok(!result.actions.includes('voices'));
  assert.equal(
    log.some((s) => /resume|start|queue\/(add|delete|update)/.test(s)),
    false,
  );
  const q = await codexNative(call, 'sid', '/p', { op: 'queue' });
  assert.deepEqual(q.rows, [{ id: 'q', requestId: 'origin', text: '[图片]', editable: false }]);
  await codexNative(call, 'sid', '/p', { op: 'edit', id: 'q', text: 'fix' });
  await assert.rejects(codexNative(call, 'sid', '/p', { op: 'thread/resume' }));
});

test('Decode samples require observed deltas of this turn, exclude tool wait and ignore duplicate totals', () => {
  const clock = new DecodeClock();
  const report = { turnId: 't', tokenUsage: { total: { outputTokens: 330 }, last: { outputTokens: 100 } } };
  clock.observe('turn/started', { turn: { id: 't' } }, 0);
  const chunk = (at: number) => clock.observe('item/agentMessage/delta', { turnId: 't', delta: 'text' }, at);
  chunk(1000);
  chunk(1500);
  assert.equal(clock.observe('thread/tokenUsage/updated', { ...report, turnId: 'x' }, 1550), undefined);
  assert.deepEqual(clock.observe('thread/tokenUsage/updated', report, 3100), {
    ms: 500,
    tokens: 100,
    total: 330,
  });
  chunk(3200);
  chunk(3500);
  assert.equal(clock.observe('thread/tokenUsage/updated', report, 3700), undefined);
  chunk(3800);
  clock.observe('item/started', { turnId: 't', item: { type: 'commandExecution' } }, 3900);
  chunk(19000);
  report.tokenUsage.total.outputTokens += 100;
  assert.equal(clock.observe('thread/tokenUsage/updated', report, 19300), undefined);
});

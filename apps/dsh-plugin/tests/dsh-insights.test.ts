import assert from 'node:assert/strict';
import test from 'node:test';
import { History, sessionId } from '../src/history.mjs';
import { SessionSource } from '../src/host.mjs';
import { summarizeContext } from '../src/insights.mjs';
import { runTool } from '../src/studio.mjs';
import { codexItem } from '@agento/core/codex';
import { emptyConversation, reduceFrame } from '@agento/core/kimi';

const row = {
  id: 'codex-1',
  deviceId: 'd',
  remoteId: 'r',
  provider: 'codex',
  title: 'Remote',
  updatedAt: '2026-12-12T01:02:03Z',
};
const id = sessionId(row.id);
const turn = (n: number, items: any[] = []) => ({ turn_id: 't' + n, ordinal: n, status: 'ended', items });
const child = codexItem({
  type: 'collabAgentToolCall',
  id: 'c',
  senderThreadId: 'r',
  receiverThreadIds: ['review'],
  tool: 'spawnAgent',
  prompt: 'review logs',
  agentsStates: { review: { status: 'completed', message: 'done' } },
});
const usage = { inputTokens: 1600, cachedInputTokens: 800, outputTokens: 100, totalTokens: 1700 };

test('Codex distinguishes window, cumulative usage, cached input and child calls', () => {
  const c = reduceFrame(emptyConversation(), {
    type: 'usage',
    usage: { total: usage, last: { totalTokens: 300 }, modelContextWindow: 2000 },
  });
  const data = summarizeContext({ ...c, turns: [{ ...turn(0, [child, child]), usage }] }, 'codex-local');
  assert.deepEqual(data.window, { used: 300, total: 2000 });
  assert.deepEqual(data.usage, { input: 1600, cached: 800, output: 100, total: 1700 });
  assert.equal(data.cumulative, true);
  assert.equal(data.childCount, 1);
  assert.equal(data.children[0].message, 'done');
  assert.equal(data.children[0].prompt, 'review logs');
});

test('Kimi normalizes disjoint cache counters and links background work without inventing tokens', () => {
  const data = summarizeContext(
    {
      turns: [
        turn(0),
        { ...turn(1), usage: { input_other: 20, input_cache_read: 100, input_cache_creation: 3, output: 8 } },
      ],
      tasks: [{ task_id: 'b', status: 'running', detached: true, command: 'make' }],
      endedTasks: [{ task_id: 'a', child_agent_id: 'helper', result_summary: 'ok', outcome: 'completed' }],
    },
    'kimi',
  );
  assert.deepEqual(data.usage, { input: 123, cached: 100, output: 8, total: 131 });
  assert.equal(data.measured, 1);
  assert.equal(data.window, undefined);
  assert.equal(data.jobs[0].background, true);
  assert.equal(data.children[0].id, 'helper');
  assert.equal(data.children[0].message, 'ok');
  assert.equal(summarizeContext({ turns: [] }, 'codex').usage, undefined);
});

test('insights skip routing instructions, reasoning, file bodies and inline image data', () => {
  const hidden = '<agent_connect_dispatch_context>PRIVATE</agent_connect_dispatch_context>hello';
  const media =
    '<attachment name="file">PRIVATE</attachment><agent_connect_media>{"names":["PRIVATE"]}</agent_connect_media>';
  const d = summarizeContext(
    {
      turns: [
        turn(0, [
          { type: 'user_message', text: hidden + media },
          { type: 'reasoning', text: 'PRIVATE' },
          { type: 'assistant_message', text: 'data:image/png;base64,PRIVATE' },
          { type: 'tool_call', input_text: 'ls', output: 'PRIVATE' },
          { type: 'file_change', changes: [{ path: 'foo', diff: 'PRIVATE' }] },
          { type: 'system', name: '上下文已压缩' },
        ]),
      ],
    },
    'codex',
  );
  assert.equal(d.turns[0].title, 'hello');
  assert.equal(d.parts.user, 5);
  assert.equal(d.files, 1);
  assert.equal(d.tools, 2);
  assert.equal(d.events[0].label, '上下文已压缩');
  assert.doesNotMatch(JSON.stringify(d), /PRIVATE/);
});

test('bounded timeline uses actual observations and counts all loaded turns', () => {
  const h = new History(row);
  const turns = Array.from({ length: 170 }, (_, i) =>
    turn(i, [{ item_id: 'q' + i, type: 'user_message', text: 'x' }]),
  );
  for (const t of turns)
    h.update({
      patch: { reset: { ...emptyConversation(), turns: [t], context: { used: t.ordinal, total: 200 } } },
    });
  assert.equal(h.contextSamples.size, 120);
  const d = summarizeContext({ turns }, 'codex', h.contextSamples);
  assert.equal(d.turns.length, 120);
  assert.equal(d.events.length, 120);
  assert.equal(d.parts.user, 170);
  assert.equal(d.turns.at(-1)?.window.used, 169);
  assert.equal(d.events[0].number, 170);
});

function fixture(online = true) {
  const source = new SessionSource({ emit() {} });
  const snapshot = {
    accounts: [],
    devices: [
      { id: 'd', name: 'Mac', access: 'ready', status: online ? 'online' : 'offline', offlineCache: !online },
    ],
    sessions: [row, { ...row, id: 'kimi', provider: 'kimi', title: 'Kimi', updatedAt: '2026-12-13T00:00:00Z' }],
  };
  source.updateIndex(snapshot);
  const calls: any[] = [];
  source.call = async (method: string, p: any) => {
    calls.push([method, p]);
    if (method === 'watch') {
      const h = source.threads.get(id).history;
      h.update({
        patch: {
          reset: {
            ...emptyConversation(),
            model: 'GPT',
            context: { used: 4, total: 100 },
            turns: [turn(0, [child])],
          },
        },
      });
    }
    if (method === 'studio' && p.action === 'child') return { turns: [turn(1)] };
    if (method === 'studio' && p.action === 'contextFleet')
      return {
        tasks: [
          { id: 'out', source: row.id, taskId: 'kimi' },
          { id: 'removed', source: row.id, taskId: 'other', prompt: 'PRIVATE' },
          { id: 'in', source: 'kimi', taskId: row.id },
        ],
        terminals: [{ processId: 'pid', itemId: 'it', command: 'npm test' }],
      };
    return null;
  };
  return { source, calls, snapshot };
}

test('overview never opens sessions, released samples live only while still paired', async () => {
  const { source, calls, snapshot } = fixture(false);
  const all = () => runTool(source, { action: 'contextOverview' });
  const rows = await all();
  assert.equal(rows[0].id, sessionId('kimi'));
  assert.deepEqual(rows.map((r: any) => [r.agent, r.provider]), [['Kimi Code', 'kimi'], ['Codex', 'codex']]);
  assert.equal(calls.length, 0);
  const data = await runTool(source, { action: 'contextInsight', sessionId: id });
  assert.equal(data.online, false);
  assert.equal(data.childCount, 1);
  assert.equal(source.threads.get(id).users, 0);
  source.release(id);
  assert.equal((await all())[1].context.used, 4);
  assert.doesNotMatch(JSON.stringify(await all()), /review logs/);
  assert.deepEqual(calls, [['watch', { key: row.id }]]);
  source.updateIndex({ ...snapshot, sessions: [] });
  assert.equal(source.insightCache.size, 0);
  assert.deepEqual(await all(), []);
  await assert.rejects(runTool(source, { action: 'contextInsight', sessionId: id }));
});

test('child drill-down is scoped, read-only, and never accepts arbitrary thread IDs', async () => {
  const { source, calls } = fixture();
  const ask = (child: string) => runTool(source, { action: 'contextInsight', sessionId: id, child });
  await assert.rejects(ask('other'), /子 Agent/);
  assert.equal(calls.length, 1);
  const sub = await ask('review');
  assert.equal(sub.count, 1);
  assert.deepEqual(calls[1], ['studio', { action: 'child', key: row.id, child: 'review' }]);
  source.call = async () => {
    source.rows.clear();
    return { turns: [turn(0)] };
  };
  await assert.rejects(ask('review'), /授权/);
  assert.equal(source.threads.get(id).users, 0);
  source.release(id);
});

test('only the selected collaboration view loads terminals and matching authorized dispatches', async () => {
  const { source, calls } = fixture();
  const d = await runTool(source, { action: 'contextFleet', sessionId: id });
  assert.deepEqual(
    d.links.map((t: any) => [t.id, t.incoming]),
    [
      ['in', true],
      ['out', false],
    ],
  );
  assert.equal(d.jobs[0].name, 'npm test');
  assert.doesNotMatch(JSON.stringify(d), /PRIVATE/);
  assert.deepEqual(calls, [['studio', { action: 'contextFleet', key: row.id }]]);
  const { source: offline } = fixture(false);
  assert.deepEqual((await runTool(offline, { action: 'contextFleet', sessionId: id })).jobs, []);
});

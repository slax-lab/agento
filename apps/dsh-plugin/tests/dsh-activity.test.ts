import assert from 'node:assert/strict';
import test from 'node:test';
import { asyncQuestions, asyncReply, questionReply, questionsFor } from '../src/controls';
import { activity } from '@agento/core/activity';
import { History, visibleUserText } from '../src/history.mjs';
import { codexItem, codexInteraction } from '@agento/core/codex';
import { emptyConversation, kimiAnswer, reduceFrame } from '@agento/core/kimi';
import { ChatSync } from '@agento/transport/sync';

test('the Codex async question and its user reply survive replay exactly once', () => {
  const q = codexItem({
    type: 'agentMessage',
    delivery: 'async',
    id: 'call_a',
    questions: [{ title: '继续吗', options: ['继续', '取消'] }],
    text: '继续吗\n1. 继续\n2. 取消',
  });
  const t = { turn_id: 'turn', status: 'running', ordinal: 0, items: [q] };
  const [{ request }] = asyncQuestions(t);
  const id = questionsFor(request)[0].id;
  assert.equal(id, '["request_user_input_async","call_a",0]');
  const reply = asyncReply(request, questionReply(request, { answers: { [id]: { ids: ['继续'] } } }));
  assert.equal(visibleUserText(reply), '继续吗\n继续');
  assert.equal(asyncQuestions({ ...t, status: 'ended' }).length, 0);
  t.items.push(codexItem({ type: 'userMessage', id: 'answer', content: [{ text: reply }] }));
  assert.equal(asyncQuestions(t).length, 0);
  const h = new History({ id: 'key', provider: 'codex' });
  h.update({ received: true, patch: { reset: { ...emptyConversation(), turns: [t] } } });
  const answer = h.records.find((r:any) => r.type === 'user/message').data;
  assert.deepEqual(answer.source.agentConnectQuestions, ['继续吗']);
  assert.deepEqual(answer.content, [{ type:'text', text:'继续' }]);
  assert.equal(
    h.records.find((v: any) => v.type === 'assistant/message').data.message.content[0].text,
    q.text,
  );
});
test('Codex and Kimi questions preserve choice IDs, custom replies, multi-select and skip', () => {
  const { request } = codexInteraction('item/tool/requestUserInput', {
    questions: [{ id: 'q', question: 'Choose', options: [{ label: 'A' }] }],
  });
  assert.deepEqual(
    { ...questionReply(request, { answers: { q: { ids: ['A'] } } }).answers },
    { q: { kind: 'single', option_id: 'A' } },
  );
  const k = {
    questions: [
      {
        id: 'q',
        multi_select: true,
        allow_other: true,
        options: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
      },
    ],
  };
  assert.deepEqual(kimiAnswer(questionReply(k, { answers: { q: { ids: ['b', 'a'], text: ' c ' } } })), {
    kind: 'question',
    answers: { q: { kind: 'multi_with_other', option_ids: ['b', 'a'], other_text: 'c' } },
  });
  assert.deepEqual(kimiAnswer(questionReply(k, { dismissed: true })), { kind: 'question', dismissed: true });
  assert.throws(() => questionReply(k, { answers: { q: { ids: ['A'] } } }));
});
test('Codex agent states merge across calls and activities, Kimi tasks stay scoped to their owner', () => {
  const spawn = codexItem({
    id: 'a',
    type: 'collabAgentToolCall',
    tool: 'spawnAgent',
    senderThreadId: 'root',
    receiverThreadIds: ['c'],
    model: 'demo',
    prompt: 'task',
  });
  const wait = codexItem({
    id: 'b',
    type: 'collabAgentToolCall',
    tool: 'wait',
    agentsStates: { c: { status: 'completed', message: 'result' } },
  });
  const done = codexItem({
    id: 'c',
    type: 'subAgentActivity',
    kind: 'completed',
    agentThreadId: 'c',
    agentPath: '/child',
  });
  const v = activity({
    ...emptyConversation(),
    turns: [{ ordinal: 0, turn_id: '1', items: [spawn, wait, done] }],
  });
  assert.equal(v.children.length, 1);
  assert.equal(v.children[0].message, 'result');
  assert.equal(v.children[0].model, 'demo');
  let state = emptyConversation();
  for (const agent_id of ['main', 'child'])
    state = reduceFrame(state, {
      type: 'task.list',
      agent_id,
      tasks: [{ task_id: '1', status: 'running', kind: 'shell' }],
    });
  state = reduceFrame(state, {
    type: 'task',
    task_id: '1',
    agent_id: 'main',
    kind: 'subagent',
    child_agent_id: 'child',
    status: 'ended',
    outcome: 'completed',
    result_summary: 'done',
  });
  assert.equal(state.tasks?.length, 1);
  assert.equal(state.tasks?.[0].agent_id, 'child');
  assert.equal(activity(state).children[0].message, 'done');
});
test('late completion and live deltas keep a single correct final message in the DSH journal', () => {
  const h = new History({ id: 'x', provider: 'codex' }),
    sync = new ChatSync();
  const c = emptyConversation();
  c.turns = [
    {
      turn_id: 't',
      ordinal: 0,
      status: 'running',
      items: [{ type: 'assistant_message', item_id: 'a', text: 'hello' }],
    },
  ];
  h.update({ received: true, patch: sync.next(c) });
  const state = reduceFrame(c, {
    type: 'item.delta',
    turn_id: 't',
    item_id: 'a',
    field: 'text',
    delta: ' world',
  });
  const frames = h.update({ received: true, patch: sync.next(state) });
  assert.ok('frame' in frames[0]);
  assert.equal(frames[0].frame.chunk.text, ' world');
  const ended = { ...state, turns: [{ ...state.turns[0], status: 'ended' }] };
  h.update({ received: true, patch: sync.next(ended) });
  const late = reduceFrame(ended, {
    type: 'item.ended',
    turn_id: 't',
    item: { type: 'assistant_message', item_id: 'b', text: 'final' },
  });
  h.update({ received: true, patch: sync.next(late) });
  assert.deepEqual(
    h.records
      .filter((r: any) => r.type === 'assistant/message')
      .map((r: any) => r.data.message.content[0].text),
    ['hello world', 'final'],
  );
});

test('session activities show native progress and deduplicate the Kimi agent and its owning job', async () => {
  const { agentActivity, currentActivity, attentionOf } = await import('../src/agent-activity.mjs');
  const conversation = {
    ...emptyConversation(), plan:[{step:'done',status:'completed'},{step:'now',status:'in_progress'}],
    tasks:[{task_id:'t', status:'running', child_agent_id:'child'}, {task_id:'b',status:'running',command:'build'}],
    childPlans:{child:{entries:[{step:'child step',status:'inProgress'}]}},
    turns:[{items:[codexItem({ type:'subAgentActivity',id:'c',kind:'started',agentThreadId:'other',agentPath:'/child' })]}],
  };
  const active = agentActivity(conversation,true);
  assert.equal(active.rows.length,3);
  assert.ok(active.rows.some((r:any)=>r.text.includes('child step')));
  assert.deepEqual(currentActivity(active),{done:1,total:2,current:{id:'step/1',status:'running',text:'now'},agents:2,jobs:1});
  assert.deepEqual(agentActivity(conversation,false),{plan:[],rows:[]});
  assert.equal(attentionOf({ byId:{a:{projectionValues:{agentConnectPending:'question'}}} },'a'),'question');
  assert.equal(attentionOf({ byId:{a:{projectionValues:{agentConnectPending:'question',agentConnectOrigin:{online:false}}}} },'a'), undefined);
});

test('activity details keep controls on each child and preserve orphan and terminal jobs', async () => {
  const { groupActivity } = await import('../src/agent-activity.mjs');
  const children = [{ id: 'old', status: 'completed' }, { id: 'child', status: 'running' }];
  const jobs = [
    { id: 'j1', child: 'child', active: true },
    { id: 'j2', child: 'child', active: false },
    { id: 'j3', child: 'missing' },
    { id: 'j4', kind: 'terminal', active: true },
  ];
  const { agents, tasks } = groupActivity(children, jobs);
  assert.deepEqual(agents, [
    { child: children[1], jobs: jobs.slice(0, 2) },
    { child: children[0], jobs: [] },
  ]);
  assert.deepEqual(tasks, [jobs[3], jobs[2]]);
});

test('floating previews isolate progress, agents and jobs and keep stable target IDs', async () => {
  const { previewRows, activityTabs } = await import('../src/agent-activity.mjs');
  const step = { id: 'step/0', status: 'running', text: 'verify' };
  const done = { id: 'agent/old', status: 'done', text: 'draft' };
  const agent = { id: 'agent/member/7', status: 'running', text: 'review' };
  const job = { id: 'job/["main","task/1"]', status: 'attention', text: 'test' };
  const view = { plan: [step], rows: [done, job, agent] };
  assert.deepEqual(previewRows(view, 'plan'), [step]);
  assert.deepEqual(previewRows(view, 'agent'), [agent, done]);
  assert.deepEqual(previewRows(view, 'job'), [job]);
  assert.deepEqual(previewRows(undefined, 'agent'), []);
  assert.deepEqual(view.rows, [done, job, agent]);
  assert.equal(new Set(Object.values(activityTabs)).size, 3);
});

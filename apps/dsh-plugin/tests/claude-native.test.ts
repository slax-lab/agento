import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ClaudeClient } from '@agento/core/claude';
import { ConversationPool } from '@agento/core/conversation-pool';
import { questionReply } from '@agento/core/questions';
import type { ProcessTransport } from '@agento/core/stdio';
import { delegatedTurn, messageProgress } from '../src/delegated-turn.mjs';
import { history } from '../src/runtime/local.mjs';
import { PromptPrediction } from '../src/prompt-prediction';

test('Claude forks only the active transcript, including after a native rewind and another prompt', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agento-transcript-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, '.claude', 'projects', 'project');
  await mkdir(project, { recursive: true });
  const session = randomUUID();
  const row = (type: string, text: string, parentUuid: string | null) => ({
    type,
    sessionId: session,
    uuid: randomUUID(),
    cwd: dir,
    parentUuid,
    timestamp: new Date().toISOString(),
    message: { role: type, content: text },
  });
  const a = row('user', 'first', null),
    b = row('assistant', 'answer', a.uuid),
    c = row('user', 'discard', b.uuid),
    d = row('assistant', 'abandoned', c.uuid);
  const next = row('user', 'next', b.uuid),
    last = row('assistant', 'done', next.uuid);
  const data = [
    a,
    b,
    c,
    d,
    { type: 'last-prompt', rewound: true, leafUuid: b.uuid },
    next,
    last,
    { ...row('assistant', 'child', last.uuid), isSidechain: true },
    { type: 'custom-title', customTitle: '用户标题' },
    { type: 'ai-title', aiTitle: '自动标题' },
  ]
    .map((v) => JSON.stringify(v) + '\n')
    .join('');
  const file = join(project, session + '.jsonl');
  await writeFile(file, data);
  const texts = async (id: string) =>
    ((await history(dir, 'claudeHistory', { session: id })) as any[]).map((r) => r.message.content);
  assert.equal(((await history(dir, 'claudeSessions', {})) as any[])[0].title, '用户标题');
  assert.deepEqual(await texts(session), ['first', 'answer', 'next', 'done']);
  await assert.rejects(history(dir, 'claudeFork', { session, turn: c.uuid }), /分叉位置/);
  for (const turn of [b.uuid, undefined]) {
    const child = (await history(dir, 'claudeFork', { session, turn })) as any;
    assert.notEqual(child.id, session);
    assert.deepEqual(await texts(child.id), turn ? ['first', 'answer'] : ['first', 'answer', 'next', 'done']);
    assert.doesNotMatch(await readFile(join(project, child.id + '.jsonl'), 'utf8'), /discard|abandoned/);
  }
  assert.equal(await readFile(file, 'utf8'), data);
});

function fixture() {
  const processes: { input: any[]; args: string[]; emit: (v: any) => void; closed: boolean }[] = [];
  const log: any[] = [];
  const client = new ClaudeClient({
    uuid: randomUUID,
    available: async () => true,
    sessions: async () => [],
    catalogCwd: () => '/tmp',
    history: async () => log,
    async process(_cwd, args) {
      const current = { input: [] as any[], args, closed: false, emit: (m: any) => pipe.onMessage?.(m) };
      const pipe: ProcessTransport = {
        close() {
          current.closed = true;
        },
        async write(v) {
          current.input.push(v);
          if (v.type !== 'control_request') return;
          const response: Record<string, object> = {
            initialize: {
              models: [{ value: 'sonnet', supportedEffortLevels: ['medium'] }],
              capabilities: ['rewind_refuse_if_open_elsewhere_v1'],
            },
            rewind_conversation: { rewound: true },
          };
          current.emit({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: v.request_id,
              response: response[v.request.subtype] || {},
            },
          });
        },
      };
      processes.push(current);
      return pipe;
    },
  });
  const id = 'demo';
  client.remember({ id, cwd: '/tmp', title: 'Example', updated_at: '' });
  const pool = new ConversationPool(() => {});
  const open = () => pool.ready(pool.open(id, client, 'localhost', id, '/tmp'));
  return { client, processes, id, open, pool, log };
}

test('Claude empty model catalog uses an isolated probe, suggestions follow the reader and retain permissions on restart', async (t) => {
  const { client, processes, id, open, pool } = fixture();
  t.after(() => pool.closeAll());
  assert.equal((await client.deviceOptions()).models[0].id, 'sonnet');
  assert.ok(processes[0].args.includes('--no-session-persistence'));
  assert.equal(processes[0].closed, true);
  assert.equal(processes[0].input.length, 1);
  client.setSuggestions('localhost', id, true);
  const entry = await open();
  const prediction = new PromptPrediction();
  pool.observe(id, (frame) => prediction.observe(pool.get(id), frame, () => {}));
  const proc = processes[1];
  assert.equal(proc.input[0].request.promptSuggestions, true);
  await client.send('localhost', id, 'first', 'u', {
    permission: 'dontAsk',
    model: 'sonnet',
    effort: 'medium',
  });
  proc.emit({ type: 'assistant', uuid: 'a', message: { content: 'ok' } });
  proc.emit({ type: 'result' });
  proc.emit({ type: 'prompt_suggestion', session_id: 'wrong', suggestion: 'wrong' });
  assert.equal(prediction.value, undefined);
  proc.emit({ type: 'prompt_suggestion', suggestion: 'continue' });
  assert.deepEqual(prediction.value, { turnId: 'a', text: 'continue' });
  assert.equal(entry.conversation.turns.at(-1)?.turn_id, 'a');
  client.setSuggestions('localhost', id, false);
  await client.send('localhost', id, 'second', 'u2');
  assert.ok(proc.closed);
  assert.deepEqual(
    processes[2].input.map((v) => v.request?.subtype || v.type),
    ['initialize', 'set_permission_mode', 'set_model', 'apply_flag_settings', 'user'],
  );
  assert.equal(processes[2].input[0].request.promptSuggestions, false);
  assert.equal(processes[2].input[1].request.mode, 'dontAsk');
  assert.equal(prediction.value, undefined);
  processes[2].emit({ type: 'result' });
});

test('Claude questions use DSH answers, child results cannot clear parent approvals and rewind checks the tail', async (t) => {
  const { client, processes, id, open, pool, log } = fixture();
  t.after(() => pool.closeAll());
  log.push(
    { type: 'user', uuid: 'u', message: { content: 'question' } },
    { type: 'assistant', uuid: 'a', message: { content: 'answer' } },
  );
  const entry = await open(),
    proc = processes[0];
  const request = (request_id: string, tool_name: string, input: any) =>
    proc.emit({
      type: 'control_request',
      request_id,
      request: { subtype: 'can_use_tool', tool_name, input },
    });
  request('q', 'AskUserQuestion', {
    questions: [{ question: 'Which?', multiSelect: true, options: [{ label: 'One' }, { label: 'Two' }] }],
  });
  const q = entry.conversation.interactions[0];
  assert.equal(q.kind, 'question');
  await assert.rejects(
    client.answer('localhost', id, 'q', { answers: { 0: { option_id: 'wrong' } } }),
    /变化/,
  );
  await client.answer(
    'localhost',
    id,
    'q',
    questionReply(q.request, { answers: { 0: { ids: ['Two'], text: 'Three' } } }),
  );
  assert.equal(proc.input.at(-1).response.response.updatedInput.answers['Which?'], 'Two, Three');
  request('a', 'Bash', { command: 'pwd' });
  proc.emit({ type: 'result', parent_tool_use_id: 'child' });
  assert.equal(entry.conversation.interactions[0].kind, 'approval');
  await assert.rejects(client.revert('localhost', id, 'u', 'a'), /待确认/);
  await client.answer('localhost', id, 'a', { decision: 'denied' });
  assert.equal(proc.input.at(-1).response.response.behavior, 'deny');
  await assert.rejects(client.revert('localhost', id, 'u', 'old'), /变化/);
  await client.revert('localhost', id, 'u', 'a');
  assert.deepEqual(proc.input.at(-1).request, {
    subtype: 'rewind_conversation',
    target_message_uuid: 'u',
    refuse_if_open_elsewhere: true,
  });
  assert.equal(entry.conversation.turns.length, 0);
});

test('stream JSON keeps the board active through tools, waits for result and never adopts the next reply', async (t) => {
  const { client, processes, id, open, pool } = fixture();
  t.after(() => pool.closeAll());
  const entry = await open();
  const marker = '[Kanban K-25] ';
  const history = {
    row: { provider: 'relay', sourceProvider: 'claude' },
    get conversation() {
      return entry.conversation;
    },
  };
  const source = { threads: new Map([[id, { live: true, history }]]) };
  const progress = () => messageProgress(source, id, marker);
  await client.send('localhost', id, marker + 'check', 'first');
  const proc = processes.at(-1)!;
  assert.equal(progress()?.result?.status, '执行中');
  proc.emit({ type: 'assistant', uuid: 'early', message: { content: 'intermediate' } });
  proc.emit({
    type: 'assistant',
    uuid: 'tools',
    message: { content: [{ type: 'tool_use', name: 'FileRead', id: 'r' }] },
  });
  assert.equal(progress()?.result?.stage, undefined);
  proc.emit({ type: 'assistant', uuid: 'final', message: { content: 'final result' } });
  assert.equal(progress()?.result?.stage, undefined);
  proc.emit({ type: 'result' });
  assert.deepEqual(progress(), {
    ownTurn: true,
    result: { status: '等待验收', stage: 'review', answer: 'final result' },
  });
  await client.send('localhost', id, 'unrelated', 'second');
  proc.emit({ type: 'assistant', uuid: 'other', message: { content: 'private answer' } });
  proc.emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { text: 'partial' } } });
  proc.emit({ type: 'result', is_error: true, errors: ['failed'] });
  assert.equal(progress()?.result?.answer, 'final result');
  assert.equal(progress()?.ownTurn, false);
  const turn = delegatedTurn(
    { provider: 'qwen-local' },
    entry.conversation.turns,
    (v: any) => v.turn_id === 'second',
  );
  assert.equal(turn.outcome, 'failed');
});

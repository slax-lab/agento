import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudAgent } from '../src/runtime/cloud';
import { cursorLaunch, cursorNative, cursorPrompt } from '../src/runtime/cursor-cloud';
import { CursorHistory } from '../src/runtime/cursor-history';
import { repositoryPath } from '@agento/core/repositories';
import { agentProfile, projectOptions } from '@agento/core/agent-profiles';

const png = { id: 'a', name: 'image.png', mime: 'image/png', size: 3, data: 'YWJj' };
const row = { id: 'bc-a', status: 'ACTIVE', name: 'Task' };
test('Cursor native multi-repository launch and follow-up keep images, plan, model and steer separate', async (t) => {
  const bodies: any[] = [];
  const actions: string[] = [];
  const client = new CloudAgent('cursor', { async load() {}, async save() {} });
  t.after(() => client.suspend());
  t.mock.method(globalThis, 'fetch', async (url: URL, opts: any) => {
    assert.equal(url.origin, 'https://api.cursor.com');
    const body = opts.body && JSON.parse(opts.body);
    if (body) bodies.push(body);
    if (url.pathname === '/v1/models') return Response.json({ items: [{ id: 'm' }] });
    if (url.pathname === '/v1/agents') {
      if (body) return Response.json({ agent: row, run: { id: 'r1' } });
      return Response.json({ items: [row, { id: 'bc-b', status: 'ARCHIVED' }] });
    }
    if (url.pathname.endsWith('/runs'))
      return Response.json(body.delivery ? { delivery: 'queued' } : { run: { id: 'r2' } });
    actions.push(opts.method + ' ' + url.pathname);
    return Response.json({ id: 'bc-a' });
  });
  await client.configure({ url: '', token: 'fake' });
  const d = (await client.devices()).devices[0].device_id;
  assert.deepEqual(
    (await client.sessions(d)).items.map((r) => r.id),
    ['bc-a'],
  );
  assert.deepEqual(
    (await client.archivePage(d)).items.map((r) => r.id),
    ['bc-b'],
  );
  assert.ok(projectOptions({ provider: 'cursor' }).multi && agentProfile({ provider: 'cursor' }).archives);
  const caps = await client.capabilities(d);
  assert.ok(caps.plan && caps.steer && caps.images && caps.files && caps.models[0].id === 'm');
  assert.deepEqual(caps.nativeActions, ['branches', 'artifacts', 'usage']);
  assert.equal(repositoryPath('https://github.com/o/a/'), '/o/a');
  assert.equal(repositoryPath('https://evil.invalid/o/a'), '');
  assert.throws(() => cursorLaunch('/o/a', 'x', { workspaceRoots: ['/o/b', '/o/a'] }));
  assert.throws(() => cursorLaunch('/o/a', 'x', { workspaceRoots: ['/o/a', '/O/A'] }));
  assert.throws(() => cursorPrompt('x', { attachments: Array(6).fill(png) }));
  assert.throws(() => cursorPrompt('x', { attachments: [{ ...png, mime: 'application/zip' }] }));
  const a = await client.launch(d, '/o/a', 'work', 'm', {
    workspaceRoots: ['/o/a', '/o/b'],
    attachments: [png],
    plan: true,
  });
  assert.equal(a.cwd, '/o/a');
  assert.deepEqual(bodies[0], {
    repos: [{ url: 'https://github.com/o/a' }, { url: 'https://github.com/o/b' }],
    prompt: { text: 'work', images: [{ data: 'YWJj', mimeType: 'image/png' }] },
    mode: 'plan',
    model: { id: 'm' },
  });
  await client.send(d, a.id, 'implement', '2', { model: 'm', plan: false });
  assert.deepEqual(bodies[1], { model: { id: 'm' }, mode: 'agent', prompt: { text: 'implement' } });
  const ack = await client.steer(d, a.id, 'wait', '3', { model: 'm', plan: true });
  assert.equal(ack.delivery, 'queued');
  assert.deepEqual(bodies[2], { delivery: 'steer', prompt: { text: 'wait' } });
  await client.sessionAction(d, a.id, 'archive');
  await client.unarchive(d, a.id);
  await client.sessionAction(d, a.id, 'delete');
  assert.deepEqual(actions, [
    'POST /v1/agents/bc-a/archive',
    'POST /v1/agents/bc-a/unarchive',
    'DELETE /v1/agents/bc-a',
  ]);
  await assert.rejects(client.unarchive(d, 'bc-b'), /未确认/);
  await assert.rejects(client.sessionAction(d, a.id, 'fork'));
});

test('Cursor artifacts bind version and session, never expose signed URLs or send the API key to storage', async (t) => {
  let url = 'https://bucket.s3.us-east-1.amazonaws.com/f?sig=private';
  let version = 'v1';
  const calls: string[] = [];
  const http = async (path: string) => {
    calls.push(path);
    if (path.endsWith('/artifacts'))
      return {
        items: [
          { path: 'artifacts/a b.zip', sizeBytes: 3, updatedAt: version },
          { path: '../out', sizeBytes: 3 },
          { path: 'big', sizeBytes: 1e9 },
        ],
      };
    return { url, expiresAt: new Date(Date.now() + 30000).toISOString() };
  };
  const act = (op: string, id?: string, agent = 'a') =>
    cursorNative(
      http,
      agent,
      '/v1/agents/' + agent,
      { op, id },
      new AbortController().signal,
    ) as Promise<any>;
  const { rows } = await act('artifacts');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].download, false);
  assert.ok(!JSON.stringify(rows).includes('private'));
  await assert.rejects(act('artifactBytes', rows[0].id, 'b'));
  await assert.rejects(act('artifactBytes', rows[1].id));
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (_url: URL, opts: any) => {
    downloads++;
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers, undefined);
    return new Response('abc');
  });
  assert.equal((await act('artifactBytes', rows[0].id)).dataBase64, 'YWJj');
  assert.ok(calls.at(-1)?.endsWith('path=artifacts%2Fa%20b.zip'));
  url = 'https://example.com/?sig=private';
  await assert.rejects(act('artifactBytes', rows[0].id), /链接失效/);
  version = 'v2';
  await assert.rejects(act('artifactBytes', rows[0].id), /重新选择/);
  assert.equal(downloads, 1);
});

test('Cursor stream shows tool progress and final response once, reads cache breakdown and handles failed runs', async (t) => {
  let latest: any = { id: 'r1', status: 'WAITING_FOR_BACKGROUND_WORK' };
  const frames: any[] = [];
  const http = async (path: string) => {
    if (path.endsWith('/conversation'))
      return { messages: [{ type: 'user_message', id: 'u' + latest.id, text: 'check' }] };
    if (path.endsWith('/usage'))
      return {
        totalUsage: {
          inputTokens: 3,
          cacheReadTokens: 4,
          cacheWriteTokens: 2,
          outputTokens: 1,
          totalTokens: 10,
        },
        runs: [latest],
      };
    return { items: [latest] };
  };
  const h = new CursorHistory(
    '/v1/agents/bc-a',
    http,
    async (path) => {
      assert.equal(path, '/v1/agents/bc-a/runs/r1/stream');
      const event = (type: string, data: any, id: string) =>
        'event: ' + type + '\r\nid: ' + id + '\r\ndata: ' + JSON.stringify(data) + '\r\n\r\n';
      const text =
        event('status', { runId: 'r1', status: 'RUNNING' }, '1') +
        event('assistant', { text: 'starting' }, '2') +
        event('assistant', { text: 'starting' }, '2') +
        event('tool_call', { callId: 'x', name: 'read', args: { path: 'test' }, status: 'running' }, '3') +
        event(
          'tool_call',
          { callId: 'x', name: 'read', status: 'completed', result: { success: true } },
          '4',
        ) +
        event('result', { runId: 'r2', status: 'ERROR', text: 'unrelated' }, '5') +
        event('result', { runId: 'r1', status: 'FINISHED', text: 'done' }, '6') +
        event('done', {}, '7');
      return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
    },
    () => {},
    (f) => frames.push(f),
  );
  t.after(() => h.close());
  assert.equal((await h.read())[0].status, 'running');
  await new Promise((resolve) => setTimeout(resolve, 110));
  const turn = frames[0].turns[0];
  assert.equal(turn.outcome, 'completed');
  assert.deepEqual(
    turn.items.map((i: any) => i.text || i.name),
    ['check', 'starting', 'read', 'done'],
  );
  assert.equal(turn.items[2].outcome, 'completed');
  latest = {
    ...latest,
    status: 'FINISHED',
    result: 'done',
    git: { branches: [{ repoUrl: 'org/a', branch: 'abc', prUrl: 'https://github.com/org/a/pull/7' }] },
  };
  assert.equal((await h.read())[0].items.length, 4);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(frames.at(-1).usage.total, {
    inputTokens: 9,
    cachedInputTokens: 4,
    cacheWriteInputTokens: 2,
    outputTokens: 1,
    totalTokens: 10,
  });
  const branches: any = await cursorNative(
    http,
    'bc-a',
    '/v1/agents/bc-a',
    { op: 'branches' },
    new AbortController().signal,
  );
  assert.equal(branches.rows[0].name, 'org/a · abc');
  latest = { id: 'r2', status: 'ERROR' };
  const failed = (await h.read())[0];
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.items.length, 1);
});

test('Cursor separates a new run from a delayed conversation snapshot even after completion', async (t) => {
  const messages = [
    { type: 'user_message', id: 'u1', text: 'first' },
    { type: 'assistant_message', id: 'a1', text: 'old' },
  ];
  let run = { id: 'r1', status: 'FINISHED', result: 'old' };
  const history = new CursorHistory(
    '/v1/agents/demo',
    async (path) => (path.endsWith('/conversation') ? { messages } : { items: [run] }),
    async () => new Response(null, { status: 404 }),
    () => {},
    () => {},
  );
  t.after(() => history.close());
  await history.read();
  run = { id: 'r2', status: 'RUNNING', result: '' };
  const pending = await history.read();
  assert.deepEqual(
    pending.map((t) => [t.turn_id, t.status]),
    [
      ['u1', 'ended'],
      ['r2', 'running'],
    ],
  );
  run = { ...run, status: 'FINISHED', result: 'new' };
  const done = await history.read();
  assert.deepEqual(
    done.map((t) => t.items.map((i) => i.text)),
    [['first', 'old'], ['new']],
  );
  messages.push(
    { type: 'user_message', id: 'u2', text: 'second' },
    { type: 'assistant_message', id: 'a2', text: 'new' },
  );
  const caughtUp = await history.read();
  assert.deepEqual(
    caughtUp.map((t) => t.items.map((i) => i.text)),
    [
      ['first', 'old'],
      ['second', 'new'],
    ],
  );
  assert.equal(caughtUp[1].items.at(-1)?.phase, 'final_answer');
});

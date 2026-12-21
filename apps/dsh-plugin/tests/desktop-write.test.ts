import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activate } from '../src/engine';
import { clients, desktops, desktopHost, hub, pool } from '../src/runtime/service';
import { approvalIdentity } from '@agento/core/approvals';
import { asyncQuestions } from '@agento/core/questions';

test('forwarded Codex actions use the direct engine and exact native RPC even when the receiving reader is empty', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'agento-engine-'));
  const original = process.env.HOME;
  process.env.HOME = home;
  const engine = activate(
    () => {},
    () => {},
  );
  t.after(async () => {
    try {
      await engine.close();
    } finally {
      if (original === undefined) delete process.env.HOME;
      else process.env.HOME = original;
      await rm(home, { recursive: true, force: true });
    }
  });
  const device = (provider: string, remoteId: string) => {
    const value = {
      id: JSON.stringify([provider, remoteId]),
      provider,
      remoteId,
      hostName: 'codex',
      name: 'test',
      status: 'online',
      access: 'ready',
    };
    (hub as any).devices.set(value.id, value);
    return value;
  };
  const direct = device('codex', 'north');
  let scope = { deviceIds: [direct.id], write: true };
  t.mock.method((desktopHost as any).relay, 'scope', () => scope);
  const info = await desktopHost.request('peer', 'info', {});
  const forwarded = device('relay', 'peer:' + info.agents[0].targetId);
  const requests: string[] = [];
  const transport = {
    request(method: string, p: any) {
      requests.push(method);
      return desktopHost.request('peer', method, JSON.parse(JSON.stringify(p)));
    },
    stop() {},
  };
  (desktops as any).links.set('peer', {
    ...info,
    pair: { deviceId: 'peer' },
    online: true,
    sessionWrites: info.sessionWrites === 1,
    transport,
  });
  const row = (d: any, id: string) =>
    hub.upsert(d, { id, title: 'test', cwd: home, updated_at: new Date().toISOString() });
  const source = row(direct, 'thread'),
    receiver = row(forwarded, 'thread');
  // The sharing computer's local Codex can mirror the very same UUID.
  // Its sidebar hides the direct row, but that row still owns the forwarded writer.
  row(device('codex-local', 'localhost'), 'thread');
  assert.equal(
    hub.snapshot().sessions.some((s) => s.id === source.id),
    false,
  );
  const calls: any[] = [];
  const codex = clients.codex as any;
  const turn = {
    turn_id: 'active',
    ordinal: 1,
    status: 'running',
    items: [
      {
        type: 'assistant_message',
        item_id: 'question',
        delivery: 'async',
        questions: [{ title: 'Which?', options: ['yes', 'no'] }],
      },
    ],
  };
  const stream = {
    rpc: async (method: string, params: any) => {
      calls.push({ method, params });
      return {};
    },
  };
  t.mock.method(codex, 'stream', async (id: string) => {
    assert.equal(id, 'north');
    return stream;
  });
  t.mock.method(codex, 'watch', (_device: string, session: string, frame: any, status: any) => {
    status('已连接');
    frame({ type: 'turns', session_id: session, agent_id: 'main', turns: [turn] });
    return () => {};
  });
  t.mock.method(codex, 'capabilities', async () => ({ models: [], skills: [] }));
  codex.activeTurns.set(codex.threadKey('north', 'thread'), 'active');
  const steer = { text: 'continue', messageId: 'request', options: {} };
  await engine.call('steer', { ...steer, key: receiver.id });
  assert.equal(pool.get(receiver.id), undefined);
  assert.ok(pool.get(source.id), 'host connection must survive a mirror refresh');
  await engine.call('steer', { ...steer, key: source.id });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].method, 'turn/steer');
  assert.equal(calls[0].params.expectedTurnId, 'active');
  assert.equal(calls[0].params.clientUserMessageId, 'request');
  const question = asyncQuestions(turn)[0];
  const reply = { answers: { [question.request.questions[0].id]: { text: 'yes' } } };
  const answer = {
    key: receiver.id,
    messageId: 'answer',
    interaction: question.interaction_id,
    reply,
    expected: approvalIdentity(question.request),
    options: { replyTurnId: 'fake' },
  };
  await assert.rejects(engine.call('answer', { ...answer, expected: 'expired' }), /审批已过期/);
  await engine.call('answer', answer);
  assert.equal(calls[2].params.expectedTurnId, 'active');
  assert.match(calls[2].params.input[0].text, /Which\?/);
  await assert.rejects(engine.call('answer', { ...answer, key: source.id }), /审批已过期/);
  assert.deepEqual(requests, ['steer', 'answer', 'answer']);
  assert.equal(calls.length, 3);
  const send = { text: 'next', messageId: 'send-id', trackOrigin: true, options: {} };
  await engine.call('send', { ...send, key: receiver.id });
  await engine.call('send', { ...send, key: source.id });
  assert.equal(calls[3].method, 'turn/start');
  assert.deepEqual(calls[3], calls[4]);
  await engine.call('stop', { key: receiver.id });
  await engine.call('stop', { key: source.id });
  assert.equal(calls[5].method, 'turn/interrupt');
  assert.deepEqual(calls[5], calls[6]);
  // Authorization can change while an agent refreshes the model catalogue.
  t.mock.method(codex, 'controls', async () => {
    scope = { ...scope, write: false };
    return { models: [], skills: [], plan: true };
  });
  await assert.rejects(
    engine.call('send', { ...send, key: receiver.id, options: { plan: true } }),
    /共享权限已变更/,
  );
  assert.equal(calls.length, 7);
  hub.remove(source.id);
  assert.equal(pool.get(source.id), undefined);
});

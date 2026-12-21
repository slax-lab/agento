import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { saveShare, removeShare } from '../src/shares.mjs';
import { nextSend, send } from '../src/feishu.mjs';
import { shareInbox, recoverShared, bindShared } from '../src/sharing.mjs';

function fixture(t: TestContext) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const signal = new AbortController().signal;
  const requests: any[] = [];
  const agent = {
    isolatedChat: true,
    setupTools: async () => {},
    sessionOnly: true,
    validate: async (cfg: any) => ({ device: { label: cfg.deviceId } }),
    ask: async (req: any) => {
      requests.push(req);
      req.created({ sessionId: req.previous || 's' + requests.length, cwd: req.config.cwd });
      if(req.text.startsWith('创建任务 '))req.tool?.({action:'create_task',title:req.text.slice(5)});
      return 'ok';
    },
  };
  const verify = async (profile: string) => ({
    appAccount: 'app-' + profile.replace('-alias', ''),
    name: profile,
    account: 'user-' + profile,
  });
  const add = (profile: string, changes = {}) =>
    saveShare(
      b,
      {
        profile,
        name: profile,
        shareId: 'new',
        enabled: true,
        deviceId: profile,
        cwd: '/repo',
        model: profile,
        sessionOnly: true,
        defaults: ['chat', 'create'],
        replyDone: true,
        ...changes,
      },
      agent,
      signal,
      verify as any,
    );
  const listen = (id: string) => {
    const receive = shareInbox(b, b.bot(id), {
      agent: () => agent,
      signal,
      invoke: async () => {},
      check: async () => {},
      status: {},
    });
    let counter = 0;
    return (content: string) =>
      receive({
        content,
        chat_type: 'p2p',
        chat_id: 'oc_x',
        message_id: 'om_' + ++counter,
        sender_type: 'user',
        sender_id: 'ou_x',
        message_type: 'text',
      });
  };
  return { b, add, listen, requests };
}
test('independent listeners, sessions, permissions and replies for the same member across shared Agents', async (t) => {
  const { b, add, listen, requests } = fixture(t);
  const a = await add('sales'),
    d = await add('support'),
    c = await add('qa', { defaults: ['chat'] });
  assert.equal(b.snapshot().shares.length, 3);
  assert.notEqual(a, d);
  const sales = listen(a),
    support = listen(d),
    qa = listen(c);
  await sales('first');
  await support('second');
  await sales('third');
  assert.deepEqual(
    requests.map((x) => [x.config.deviceId, x.previous]),
    [
      ['sales', undefined],
      ['support', undefined],
      ['sales', 's1'],
    ],
  );
  await sales('创建任务 A');
  await support('创建任务 B');
  await qa('创建任务 C');
  assert.equal(b.list().length, 2);
  for (const card of b.list()) {
    card.replySource = true;
    card.stage = 'done';
    b.save(card, '');
    b.notify(card, 'done');
  }
  const x = nextSend(b, false, a),
    y = nextSend(b, false, d);
  assert.equal(b.card(x.card).title, 'A');
  assert.equal(b.card(y.card).title, 'B');
  assert.equal(nextSend(b, false, c), undefined);
  await assert.rejects(
    send(b, b.bot(a), y, async () => assert.fail(), ''),
    /连接已变化/,
  );
  const msgs: any[] = [];
  await send(b, b.bot(d), y, async (args: any) => msgs.push(args), '');
  assert.equal(msgs.length, 1);
  const card = b.card(y.card);
  card.stage = 'todo';
  b.save(card, '');
  bindShared(b, card);
  assert.equal(card.assignment, 'support');
  removeShare(b, { shareId: d, revision: b.sharing(d).revision });
  assert.equal(b.card(y.card).title, 'B');
  assert.throws(() => bindShared(b, b.card(y.card)), /无法分配/);
  assert.equal(nextSend(b, false, d), undefined);
  assert.equal(nextSend(b, false, a).card, x.card);
  await sales('more');
  assert.equal(requests.at(-1).previous, 's1');
});
test('duplicate app aliases and stale updates rejected, scoped disable preserves primary monitor', async (t) => {
  const { b, add, listen } = fixture(t);
  b.set('feishu', {
    profile: 'a',
    account: 'app-a',
    appAccount: 'app-a',
    enabled: true,
    groups: [{ id: 'oc_g', words: 'bug' }],
  });
  const a = await add('a'),
    z = await add('b');
  await assert.rejects(add('b-alias'), /已被/);
  const original = b.sharing(z);
  const edit = { shareId: z, revision: original.revision };
  await listen(a)('创建任务 one');
  await listen(z)('创建任务 two');
  for (const card of b.list()) {
    card.run = { live: true, shared: true };
    b.save(card, '');
  }
  await add('b', { ...edit, enabled: false });
  recoverShared(b, z);
  assert.equal(b.active().length, 1);
  assert.equal(b.active()[0].title, 'one');
  assert.throws(() => removeShare(b, edit), /已更新/);
  await assert.rejects(add('b', edit), /已更新/);
  removeShare(b, { shareId: a, revision: b.sharing(a).revision });
  assert.equal(b.bot().dm, false);
  assert.equal(b.bot().groups[0].id, 'oc_g');
  assert.equal(b.sharing(z).name, 'b');
});
test('removing and recreating the same bot cannot rebind old tasks', async (t) => {
  const { b, add, listen } = fixture(t);
  const id = await add('a');
  await listen(id)('创建任务 old');
  removeShare(b, { shareId: id, revision: b.sharing(id).revision });
  const next = await add('a');
  assert.equal(b.sharing(next).enabled, true);
  assert.throws(() => bindShared(b, b.card(1)), /无法分配/);
});

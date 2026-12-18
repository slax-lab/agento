import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { Board } from '../src/store.mjs';
import { BotSetup } from '../src/bot.mjs';
import {
  hasAccess,
  inboxScopes,
  saveInbox,
  migrateInbox,
  startInboxPolling,
  syncMessages,
} from '../src/inbox.mjs';

const cfg = {
  profile: 'agento-test',
  account: 'acct',
  enabled: true,
  mentions: true,
  privateChats: true,
  tasks: true,
};
const me = 'ou_me';
const scope = inboxScopes(cfg).join(' ');
function login() {
  const commands: string[][] = [];
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    kill() {
      this.killed = true;
    },
    killed: false,
  });
  const id = { appId: 'cli_1', user: me, available: false, scope, userName: '小林' };
  const setup = new BotSetup(
    ((_cmd: string, args: string[]) => {
      commands.push(args);
      return child;
    }) as any,
    undefined,
    (async () => ({ ...id })) as any,
  );
  return { commands, child, id, setup };
}
test('named profile uses bounded scopes, passes only the public link, then rechecks user and skips repeat login', async () => {
  const { setup, child, id, commands } = login();
  const job = await setup.login(cfg, new AbortController().signal);
  assert.deepEqual(commands[0], ['--profile', cfg.profile, 'auth', 'login', '--json', '--scope', scope]);
  assert.ok(!scope.includes('write'));
  const url = 'https://accounts.feishu.cn/device?qa=1';
  child.stdout.write(
    JSON.stringify({ event: 'device_authorization', verification_uri_complete: url, device_code: 'secret' }) +
      '\n',
  );
  assert.deepEqual(setup.state(job.id), { id: job.id, url });
  id.available = true;
  child.emit('close', 0);
  await setImmediate();
  assert.deepEqual(setup.state(job.id), { id: job.id, authorized: true, name: '小林' });
  assert.equal((await setup.login(cfg, new AbortController().signal)).authorized, true);
  assert.equal(commands.length, 1);
  assert.equal(hasAccess(id, { ...cfg, writeTasks: true }), false);
  assert.deepEqual(inboxScopes({ tasks: true }), ['task:task:read']);
});
test('reject bad links, stale account, missing permissions and cancelled login', async () => {
  for (const mode of ['link', 'cancel', 'account', 'scope']) {
    const { setup, child, id } = login();
    const job = await setup.login(cfg, new AbortController().signal);
    if (mode === 'link')
      child.stdout.write(
        JSON.stringify({
          event: 'device_authorization',
          verification_uri_complete: 'https://accounts.feishu.cn.bad.example',
        }) + '\n',
      );
    if (mode === 'cancel') setup.cancel(job.id);
    id.available = true;
    if (mode === 'account') id.appId = 'cli_other';
    if (mode === 'scope') id.scope = 'task:task:read';
    child.emit('close', 0);
    await setImmediate();
    if (mode === 'cancel') assert.throws(() => setup.state(job.id));
    else assert.ok(setup.state(job.id).error);
    if (['cancel', 'link'].includes(mode)) assert.ok(child.killed);
  }
});
test('personal inbox only records incoming human DMs and explicit mentions once, never queues bot replies', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('feishu', { ...cfg, feedback: true, dm: true });
  saveInbox(b, cfg, 1000);
  const msg = {
    sender: { id: 'ou_other', name: '同事', sender_type: 'user' },
    message_id: 'om_1',
    chat_id: 'oc_1',
    chat_type: 'group',
    mentions: [{ id: me }],
    content: '新消息',
    message_app_link: 'https://applink.feishu.cn/qa',
  };
  const invoke = async (a: string[]) => {
    assert.ok(a.includes('user') && !a.includes('bot'));
    if (a.includes('p2p')) {
      const dm = { ...msg, chat_type: 'p2p', message_id: 'om_2' };
      return {
        messages: [
          dm,
          { ...dm, sender: { id: me }, message_id: 'om_3' },
          { ...dm, sender: { id: 'ou_x', sender_type: 'app' }, message_id: 'om_4' },
          { ...dm, deleted: true, message_id: 'om_5' },
        ],
      };
    }
    assert.ok(a.includes('--is-at-me'));
    return a.includes('next')
      ? { messages: [msg] }
      : {
          messages: [{ ...msg, message_id: 'om_6', mentions: [{ id: 'all' }] }],
          has_more: true,
          page_token: 'next',
        };
  };
  for (const key of ['privateChats', 'mentions', 'mentions', 'privateChats'])
    await syncMessages(b, cfg, invoke, me, key, 2000);
  assert.equal(b.list().length, 2);
  assert.equal(b.card(1).source.url, msg.message_app_link);
  b.tx(() => b.move(b.card(1), 'done'));
  assert.equal(b.q('select * from sends').length, 0);
  await assert.rejects(syncMessages(b, cfg, async () => ({ message_ids: ['om_x'] }), me, 'mentions', 3000));
  assert.equal(b.setting('cursor:mentions').through, 2000);
  saveInbox(b, { ...cfg, privateChats: false }, 4000);
  saveInbox(b, cfg, 5000);
  assert.equal(b.setting('cursor:privateChats').since, 5000);
  assert.equal(b.setting('cursor:mentions').since, 1000);
});
test('upgrading task sync does not opt the user into chats or lose app settings', (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('feishu', { profile: 'abc', enabled: true, account: 'me', tasks: true, dm: true, writeTasks: true });
  migrateInbox(b);
  migrateInbox(b);
  assert.equal(b.setting('feishu').dm, true);
  assert.deepEqual(b.setting('inbox'), {
    profile: 'abc',
    enabled: true,
    account: 'me',
    tasks: true,
    writeTasks: true,
    mentions: false,
    privateChats: false,
  });
});

test('polls assignments and @me every minute, private chats every two, and manual sync independently', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const life = new AbortController();
  const calls: string[][] = [];
  const manual = startInboxPolling(cfg, life.signal, async (keys: string[]) => {
    calls.push(keys);
  });
  const tick = async (ms: number) => {
    await setImmediate();
    t.mock.timers.tick(ms);
  };
  const fast = ['tasks', 'mentions'];
  const all = [...fast, 'privateChats'];
  await tick(59999);
  assert.deepEqual(calls, [all]);
  await tick(1);
  assert.deepEqual(calls, [all, fast]);
  await tick(5000);
  await manual();
  await tick(55000);
  assert.deepEqual(calls, [all, fast, all, all]);
  life.abort();
  await tick(120000);
  await manual();
  assert.equal(calls.length, 4);
});

test('private-only inbox avoids minute checks and slow sync never overlaps', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const life = new AbortController();
  const calls: string[][] = [];
  const wait = Promise.withResolvers<void>();
  const manual = startInboxPolling({ privateChats: true }, life.signal, async (keys: string[]) => {
    calls.push(keys);
    await wait.promise;
  });
  await manual();
  t.mock.timers.tick(120000);
  assert.equal(calls.length, 1);
  wait.resolve();
  await setImmediate();
  t.mock.timers.tick(60000);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(60000);
  assert.deepEqual(calls, [['privateChats'], ['privateChats']]);
  life.abort();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { botChecks, botGrants } from '../src/bot-checks.mjs';
import { BotSetup, inspectBot } from '../src/bot.mjs';

function setup() {
  const calls: string[][] = [];
  let stdin = '',
    killed = 0;
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    kill: () => killed++,
  });
  child.stdin.on('data', (v) => {
    stdin += v;
  });
  const bot = new BotSetup(
    ((command: string, args: string[]) => {
      calls.push([command, ...args]);
      return child;
    }) as any,
    async () => ({ name: 'Test', appId: 'cli_test', brand: 'feishu', grants: { stream: false } }),
  );
  return { bot, child, calls, input: () => stdin, kills: () => killed };
}

test('Feishu registration exposes only the official short-lived link and verifies its named profile', async () => {
  const { child, calls, bot } = setup();
  const { id } = bot.start({ mode: 'quick' });
  assert.deepEqual(calls[0].slice(0, 4), ['lark-cli', 'config', 'init', '--new']);
  assert.throws(() => bot.start({ mode: 'quick' }));
  child.stderr.write(
    'https://open.feishu.cn.bad.example/test\nhttps://bad@accounts.feishu.cn/\nhttps://other.example/\n',
  );
  assert.deepEqual(bot.state(id), { id });
  const url = 'https://accounts.feishu.cn/confirm?test=1&lang=zh';
  child.stderr.write('  ' + url.slice(0, 9));
  child.stderr.write(url.slice(9) + '\n');
  assert.equal(bot.state(id).url, url);
  child.emit('close', 0);
  await setImmediate();
  assert.equal(bot.state(id).profile, calls[0][calls[0].indexOf('--name') + 1]);
  assert.equal(bot.state(id).bot?.appId, 'cli_test');
  assert.deepEqual(bot.state(id).bot?.grants, { stream: false });
  assert.equal(bot.state(id).url, undefined);
});

test('existing Feishu bot uses stdin and profile add without switching profiles', async () => {
  const { child, calls, input, bot } = setup();
  const secret = 'unit-test-secret';
  const { id } = bot.start({ mode: 'existing', appId: 'cli_test', secret });
  assert.equal(input(), secret + '\n');
  assert.deepEqual(calls[0].slice(1, 3), ['profile', 'add']);
  assert.ok(calls[0].includes('--app-secret-stdin'));
  assert.ok(!calls[0].includes('--use'));
  assert.ok(!calls[0].includes(secret));
  child.stderr.write(secret + '\n');
  child.emit('close', 1);
  assert.ok(bot.state(id).error);
  assert.ok(!JSON.stringify(bot.state(id)).includes(secret));
});
test('Feishu unmount cancels only the matching job and forgets the link', () => {
  const { bot, child, kills } = setup();
  assert.throws(() => bot.start({ mode: 'existing', appId: '--new', secret: 'bad' }));
  const { id } = bot.start({ mode: 'quick' });
  bot.cancel('old');
  assert.equal(kills(), 0);
  bot.cancel(id);
  child.emit('close', 0);
  assert.equal(kills(), 1);
  assert.throws(() => bot.state(id));
});

test('bot checks the published tenant grants on the selected profile, never the pending draft or user token', async () => {
  const signal = new AbortController().signal;
  const appId = 'cli_qa';
  const calls: string[][] = [];
  const flags = await inspectBot('profile-a', appId, signal, async (profile, args, abort) => {
    assert.equal(abort, signal);
    calls.push([profile, ...args]);
    return {
      items: [
        { status: 2, scopes: [{ scope: 'cardkit:card:write' }] },
        {
          status: 1,
          publish_time: '123',
          scopes: [
            { scope: 'cardkit:card:write', token_types: ['user'] },
            { scope: 'im:message.p2p_msg:readonly', token_types: ['tenant'] },
            { scope: 'im:message.group_at_msg:readonly', token_types: ['user', 'tenant'] },
            { scope: 'im:message' },
            { scope: 'unrelated:secret' },
          ],
          event_infos: [{ event_type: 'im.message.receive_v1' }],
        },
      ],
    };
  });
  assert.deepEqual(calls, [
    [
      'profile-a',
      'api',
      'GET',
      '/open-apis/application/v6/applications/cli_qa/app_versions',
      '--params',
      '{"lang":"zh_cn","page_size":2}',
      '--as',
      'bot',
    ],
  ]);
  assert.ok(!JSON.stringify(flags).includes('unrelated'));
  const features = { shared: true, groupMentions: true };
  const checks = botChecks(flags, features);
  assert.equal(checks.length, 7);
  assert.deepEqual(
    checks.filter((x) => !x.ok).map((x) => x.scope),
    ['cardkit:card:write'],
  );
  assert.ok(botChecks(flags, { ...features, stream: false }).every((x) => x.ok));
  assert.deepEqual(
    botChecks(flags, { shared: true, stream: false, reaction: false }).map((x) => x.key),
    ['receive', 'dm', 'send'],
  );
  assert.deepEqual(
    botChecks(flags, { feedback: true }).map((x) => x.key),
    ['receive', 'groups', 'monitor', 'send'],
  );
});

test('inaccessible bot metadata stays unknown, fallback scopes require a matching app, missing events are explicit', async () => {
  const signal = new AbortController().signal;
  const app = { app_id: 'cli_qa', scopes: [{ scope: 'cardkit:card:write', token_types: ['tenant'] }] };
  const read = async (profile: string, args: string[]) => {
    if (args[2].endsWith('app_versions')) throw Error('denied');
    return { app };
  };
  const flags = await inspectBot('p', 'cli_qa', signal, read);
  const rows = botChecks(flags, { shared: true });
  assert.equal(rows.find((x) => x.key === 'stream')?.ok, true);
  assert.equal(rows.find((x) => x.key === 'receive')?.ok, undefined);
  assert.deepEqual(await inspectBot('p', 'cli_other', signal, read), {});
  assert.deepEqual(
    await inspectBot('p', 'cli_qa', signal, async () => {
      throw Error('unavailable');
    }),
    {},
  );
  assert.deepEqual(await inspectBot('p', 'cli_qa', signal, async () => ({ items: [], has_more: false })), {
    unpublished: true,
  });
  assert.deepEqual(botGrants([{}], []), { receive: false });
  const none = botChecks(botGrants([], []), { shared: true });
  assert.ok(none.every((x) => x.ok === false));
});

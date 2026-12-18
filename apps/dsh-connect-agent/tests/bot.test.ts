import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { BotSetup } from '../src/bot.mjs';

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
    async () => ({ name: 'Test', appId: 'cli_test' }),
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

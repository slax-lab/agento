import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildLocal } from '../../scripts/mobile-local.mjs';
test('mobile local build has one cross-platform lock and cleans before continuing, even after a delivery failure', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'mobile-test-'));
  t.after(() => rm(home, { recursive: true }));
  const events: string[] = [];
  const argv: [string,string,string,...string[]] = ['all', '--', 'deliver', '{platform}', '{artifact}'];
  let prior = '';
  const invoke = async (program: string, args: string[], env: any) => {
    if (program === 'npx') {
      assert.ok(args.includes('--local'));
      await assert.rejects(buildLocal(argv, invoke, home), /不能并发/);
      if (prior) await assert.rejects(stat(prior), { code: 'ENOENT' });
      events.push(args[args.indexOf('--platform') + 1]);
      prior = env.GRADLE_USER_HOME;
      await writeFile(args.at(-1)!, 'fixture');
    } else {
      assert.equal(program, 'deliver');
      assert.ok((await stat(args[1])).size);
      events.push('deliver');
      if (args[0] === 'android') throw Error('delivery failed');
    }
  };
  await assert.rejects(buildLocal(argv, invoke, home), /delivery failed/);
  assert.deepEqual(events, ['ios', 'deliver', 'android', 'deliver']);
  await assert.rejects(stat(prior), { code: 'ENOENT' });
  assert.deepEqual(await readdir(home), []);
});

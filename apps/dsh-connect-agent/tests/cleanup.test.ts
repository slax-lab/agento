import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { cleanCheckouts, cleanTaskCheckouts, idleMs, retryMs } from '../src/checkout-cleanup.mjs';

function board(t: TestContext) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('sharing', { enabled: true, deviceId: 'dev', cwd: '/repo', additionalDirs: ['/monitor'] });
  b.run("INSERT INTO shared_checkouts VALUES('dev','/wt/a','sid-a')");
  b.run("INSERT INTO shared_checkouts VALUES('dev','/wt/b','sid-b')");
  b.run("INSERT INTO shared_checkouts VALUES('dev','/wt/c','sid-c')");
  b.set('shared/v2/["s","oc","topic","omt_a","run"]', { sessionId: 'sid-a', cwd: '/wt/a', additionalDirs: ['/wt/ma'] });
  b.set('shared/v2/["s","oc","topic","omt_b","run"]', { sessionId: 'sid-b', cwd: '/wt/b', additionalDirs: ['/wt/mb'] });
  return b;
}

test('idle or orphaned direct-run checkouts are released, busy and dirty ones are kept and retried later', async (t) => {
  const b = board(t);
  const calls: any[] = [];
  const agent = {
    releaseCheckout: async (p: any) => {
      calls.push(p);
      if (p.sessionId === 'sid-b') {
        if (p.check) return true;
        throw Error('工作树仍在使用或存在未交付的改动');
      }
      return true;
    },
  };
  const signal = new AbortController().signal;
  const done = await cleanCheckouts(b, agent, signal, 1000);
  assert.deepEqual(done.sort(), ['/wt/a', '/wt/c']);
  const released = calls.filter((c) => !c.check);
  assert.deepEqual(released.find((c) => c.sessionId === 'sid-a').additionalDirs, ['/wt/ma']);
  assert.deepEqual(released.find((c) => c.sessionId === 'sid-a').roots, ['/repo', '/monitor']);
  assert.equal(calls.filter((c) => c.check).length, 2);
  // The refused tree keeps its conversation, so follow-ups still resume there.
  assert.deepEqual(
    b.q('SELECT session FROM shared_checkouts').map((r: any) => r.session),
    ['sid-b'],
  );
  assert.equal(b.setting('shared/v2/["s","oc","topic","omt_b","run"]').sessionId, 'sid-b');
  assert.equal(b.setting('shared/v2/["s","oc","topic","omt_a","run"]').sessionId, undefined);
  assert.match(b.setting('checkoutCleanup')['sid-b'].error, /未交付/);
  calls.length = 0;
  await cleanCheckouts(b, agent, signal, 2000);
  assert.equal(calls.length, 0);
  await cleanCheckouts(b, agent, signal, 1000 + retryMs);
  assert.ok(calls.some((c) => c.sessionId === 'sid-b'));
});

test('API worktrees and their extra projects are not orphans between turns', async (t) => {
  const b = board(t);
  const key = 'shared/api/["caller","chat",true]';
  b.set(key, { sessionId: 'sid-c', cwd: '/wt/c', additionalDirs: ['/wt/mc'] });
  let idle = false;
  const calls: any[] = [];
  const agent = {
    releaseCheckout: async (p: any) => {
      if (p.sessionId !== 'sid-c') return false;
      calls.push(p);
      return p.check ? idle : true;
    },
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await cleanCheckouts(b, agent, signal), []);
  assert.deepEqual(calls.map((c) => c.check), [true]);
  assert.equal(b.setting(key).sessionId, 'sid-c');
  idle = true;
  assert.deepEqual(await cleanCheckouts(b, agent, signal), ['/wt/c']);
  assert.deepEqual(calls.map((c) => c.check), [true, true, undefined]);
  assert.ok(calls.every((c) => c.idleMs === idleMs));
  assert.deepEqual(calls.at(-1).additionalDirs, ['/wt/mc']);
  assert.equal(b.setting(key).sessionId, undefined);
});

test('API cleanup uses the original share and detaches all aliases without losing a new conversation', async (t) => {
  const b = board(t);
  const key = 'shared/api/["caller","chat",true]';
  const alias = 'shared/api/["caller","alias",true]';
  b.set('sharing:other', { deviceId: 'dev', cwd: '/other', additionalDirs: ['/other-extra'] });
  const saved = { sessionId: 'sid-c', cwd: '/wt/c', roots: ['/other', '/other-extra'], additionalDirs: ['/wt/mc'] };
  b.set(key, saved);
  b.set(alias, saved);
  const released: any[] = [];
  const agent = {
    releaseCheckout: async (p: any) => {
      if (p.sessionId !== 'sid-c') return false;
      if (p.check) return true;
      released.push(p.roots);
      b.set(key, { sessionId: 'sid-new' });
      return false;
    },
  };
  assert.deepEqual(await cleanCheckouts(b, agent, new AbortController().signal), []);
  assert.deepEqual(released, [saved.roots]);
  assert.equal(b.setting(key).sessionId, 'sid-new');
  assert.deepEqual(b.setting(alias), saved);
  assert.equal(b.q("SELECT 1 FROM shared_checkouts WHERE session='sid-c'").length, 1);
});

test('a conversation that changes during an idle check is left alone', async (t) => {
  const b = board(t);
  const key = 'shared/api/["caller","chat",true]';
  b.set(key, { sessionId: 'sid-c', cwd: '/wt/c' });
  const agent = {
    releaseCheckout: async (p: any) => {
      if (p.sessionId !== 'sid-c') return false;
      if (p.check) b.set(key, { sessionId: 'sid-new' });
      return true;
    },
  };
  assert.deepEqual(await cleanCheckouts(b, agent, new AbortController().signal), []);
  assert.equal(b.setting(key).sessionId, 'sid-new');
  assert.equal(b.q("SELECT 1 FROM shared_checkouts WHERE session='sid-c'").length, 1);
});

test('a recent conversation keeps its checkout', async (t) => {
  const b = board(t);
  const agent = { releaseCheckout: async (p: any) => (p.check ? false : true) };
  await cleanCheckouts(b, agent, new AbortController().signal);
  assert.deepEqual(
    b.q('SELECT session FROM shared_checkouts ORDER BY session').map((r: any) => r.session),
    ['sid-a', 'sid-b'],
  );
  assert.equal(b.setting('shared/v2/["s","oc","topic","omt_a","run"]').sessionId, 'sid-a');
});

test('checkout cleanup leaves the worktree intact when two DSH workspaces share its directory', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const card = b.add('任务');
  card.run = { key: 'k', workspaceId: 'checkout', cwd: '/wt', roots: ['/src'], live: false };
  b.save(card);
  b.move(b.card(card.id), 'done');
  const deleted: string[] = [];
  const workspaceRegistry = {
    list: () => ['other', 'checkout'].map((id) => ({ id, defaultEnvironmentId: id })),
    environments: { mainDirectory: () => '/wt' },
    delete: async (id: string) => deleted.push(id),
  };
  let removed = false;
  await cleanTaskCheckouts({ workspaceRegistry }, b, new AbortController().signal, async () => { removed = true; });
  assert.equal(removed, false);
  assert.deepEqual(deleted, []);
  assert.match(JSON.stringify(b.history(card.id)), /其他工作区/);
});

test('an accepted automatic task removes its local worktree once and notes a refusal', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const c = b.add('任务');
  c.run = { key: 'k', live: false, cwd: '/wt/x', roots: ['/repo'], automatic: true };
  b.save(c);
  b.move(b.card(c.id), 'done');
  const removed: string[][][] = [];
  const deleted: string[] = [];
  const ctx = {
    get: () => undefined,
    workspaceRegistry: {
      list: () => [{ id: 'w1', path: '/wt/x' }],
      delete: async (id: string) => deleted.push(id),
    },
  };
  const signal = new AbortController().signal;
  await cleanTaskCheckouts(ctx, b, signal, async (roots: string[], trees: string[]) => removed.push([roots, trees]));
  assert.deepEqual(removed, [[['/repo'], ['/wt/x']]]);
  assert.deepEqual(deleted, ['w1']);
  assert.equal(b.card(c.id).run.cleaned, true);
  let again = 0;
  await cleanTaskCheckouts(ctx, b, signal, async () => {
    again++;
  });
  assert.equal(again, 0);

  const d = b.add('脏任务');
  d.run = { key: 'k2', live: false, cwd: '/wt/y', roots: ['/repo'], automatic: true };
  b.save(d);
  b.move(b.card(d.id), 'done');
  await cleanTaskCheckouts(ctx, b, signal, async () => {
    throw Error('临时工作树仍有改动');
  });
  assert.ok(b.card(d.id).run.cleanAt);
  assert.match(JSON.stringify(b.history(d.id)), /工作树未清理/);
});

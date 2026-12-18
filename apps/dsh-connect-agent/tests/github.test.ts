import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { githubSettings, syncGitHub } from '../src/github.mjs';
const cfg = {
  ...githubSettings({
    repos: 'Owner/Repo, owner/repo',
    issues: true,
    reviews: true,
    enabled: true,
    complete: true,
  }),
  id: 7,
};
const user = { id: 7, login: 'tester' };
const issue = {
  number: 12,
  state: 'open',
  title: 'Review checkout',
  repository_url: 'https://api.github.com/repos/owner/repo',
};
const pr = { ...issue, number: 17, pull_request: {} };
test('GitHub source limits repositories and rejects unsupported targets', () => {
  assert.equal(cfg.repos, 'owner/repo');
  for (const repos of ['', 'owner/../repo', '--host=other', 'https://others.example/repo', 'owner/repo?x=1'])
    assert.throws(() => githubSettings({ ...cfg, repos }));
});
test('GitHub requests are read only, scoped and idempotent, search omissions do not imply completion', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  let visible = true,
    merged = false,
    closed = false;
  const read = async (path: string, params: { q: string }) => {
    if (path === 'user') return user;
    if (path === 'search/issues') {
      assert.match(params.q, /repo:owner\/repo is:open is:(issue assignee|pr review-requested):tester/);
      return {
        total_count: visible ? 1 : 0,
        items: visible ? [params.q.includes('is:pr') ? pr : issue] : [],
      };
    }
    if (path === 'repos/owner/repo/issues/12') return { ...issue, state: closed ? 'closed' : 'open' };
    assert.equal(path, 'repos/owner/repo/pulls/17');
    return { ...pr, state: 'closed', merged_at: merged ? '2026-12-01' : null };
  };
  const sync = () => syncGitHub(b, cfg, read);
  await sync();
  await sync();
  assert.equal(b.list().length, 2);
  assert.equal(b.card(2).source.url, 'https://github.com/owner/repo/pull/17');
  b.edit({ ...b.card(1), title: 'local edit', follow: '验收' });
  visible = false;
  await sync();
  assert.equal(b.card(1).stage, 'inbox');
  assert.equal(b.card(2).stage, 'inbox');
  visible = true;
  await sync();
  visible = false;
  merged = true;
  closed = true;
  await sync();
  await sync();
  assert.equal(b.card(1).stage, 'done');
  assert.equal(b.card(2).stage, 'done');
  assert.equal(b.card(3).parent, 1);
  assert.equal(b.list().length, 3);
  assert.equal(b.q('SELECT * FROM sends').length, 0);
  visible = true;
  await sync();
  assert.equal(b.card(1).title, 'local edit');
  assert.equal(b.card(1).stage, 'todo');
});
test('changed GitHub identity blocks reads and partial results do not alter the board', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  await assert.rejects(
    syncGitHub(b, cfg, async () => ({ ...user, id: 10 })),
    /账号变化/,
  );
  await assert.rejects(
    syncGitHub(b, cfg, async (path: string) =>
      path === 'user' ? user : { items: [issue], incomplete_results: true },
    ),
    /同步异常/,
  );
  assert.equal(b.list().length, 0);
});

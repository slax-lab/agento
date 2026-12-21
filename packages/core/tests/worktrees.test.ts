import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createCheckouts, verifyCheckouts, removeCheckouts } from '../src/worktrees';

test('multi-project checkouts bind to each original, roll back partial failures and preserve prior trees', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'agento-git-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' });
  const roots = [join(home, 'alpha'), join(home, 'beta')];
  for (const path of [...roots, join(home, 'empty')]) git(home, 'init', '-q', path);
  for (const path of roots) {
    await writeFile(join(path, 'file'), 'original');
    git(path, 'add', 'file');
    git(
      path,
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--no-gpg-sign',
      '-qm',
      'init',
    );
  }
  const trees = await createCheckouts(roots, home);
  await writeFile(join(trees[0], 'file'), 'changed');
  assert.equal(await readFile(join(roots[0], 'file'), 'utf8'), 'original');
  await verifyCheckouts(roots, trees, home);
  await assert.rejects(verifyCheckouts(roots, [...trees].reverse(), home));
  await assert.rejects(verifyCheckouts(roots, roots, home));
  await assert.rejects(verifyCheckouts(roots, [trees[0]], home));
  const alias = join(home, 'alias');
  await symlink(trees[0], alias);
  await assert.rejects(verifyCheckouts(roots, [alias, trees[1]], home));
  await assert.rejects(createCheckouts([roots[0], roots[0]], home));
  const base = join(home, '.agento', 'worktrees');
  const files = await readdir(base),
    before = git(roots[0], 'worktree', 'list', '--porcelain');
  await assert.rejects(createCheckouts([roots[0], join(home, 'empty')], home));
  assert.deepEqual(await readdir(base), files);
  assert.equal(git(roots[0], 'worktree', 'list', '--porcelain'), before);
  assert.equal(await readFile(join(trees[0], 'file'), 'utf8'), 'changed');
  await assert.rejects(removeCheckouts(roots, trees, home));
  const fresh = await createCheckouts(roots, home);
  git(
    fresh[1],
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--no-gpg-sign',
    '--allow-empty',
    '-qm',
    'unpublished',
  );
  await assert.rejects(removeCheckouts(roots, fresh, home));
  await verifyCheckouts(roots, fresh, home);
  const clean = await createCheckouts(roots, home);
  await removeCheckouts(roots, clean, home);
  assert.ok(!git(roots[0], 'worktree', 'list', '--porcelain').includes(clean[0]));
});

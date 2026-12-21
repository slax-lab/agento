// Host-only Git adapter, used by the native DSH runner and local CLI providers.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, mkdtemp, mkdir, rm, rmdir } from 'node:fs/promises';
import { dirname, join, basename, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

const run = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await run('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], {
    timeout: 60000,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  });
  return stdout.trimEnd();
}

async function project(path: string) {
  if (!isAbsolute(path)) throw Error('请选择 Git 仓库根目录');
  const root = await realpath(path);
  if (root !== (await realpath(await git(root, 'rev-parse', '--show-toplevel'))))
    throw Error('独立工作树需要选择 Git 仓库根目录');
  return root;
}

const baseFor = (home: string) => join(home, '.agento', 'worktrees');
const common = async (cwd: string) =>
  realpath(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));

export async function verifyCheckouts(originals: string[], trees: string[], home = homedir()) {
  const invalid = () => Error('独立工作树或原项目已变化，请重新创建会话');
  if (!trees.length || trees.length !== originals.length || new Set(trees).size !== trees.length)
    throw invalid();
  const base = await realpath(baseFor(home));
  for (const [i, path] of trees.entries()) {
    const root = await project(originals[i]);
    if (
      dirname(dirname(path)) !== base ||
      !/^toagent-[\w-]+$/.test(basename(dirname(path))) ||
      basename(path) !== 'checkout' ||
      path === root ||
      (await project(path)) !== path
    )
      throw invalid();
    const repo = await common(root);
    const dir = await realpath(await git(path, 'rev-parse', '--absolute-git-dir'));
    if ((await common(path)) !== repo || dirname(dir) !== join(repo, 'worktrees')) throw invalid();
  }
}

export async function createCheckouts(originals: string[], home = homedir()) {
  const roots = await Promise.all(originals.map(project));
  if (!roots.length || new Set(roots).size !== roots.length) throw Error('请选择不同的 Git 仓库');
  await mkdir(baseFor(home), { recursive: true, mode: 0o700 });
  const base = await realpath(baseFor(home));
  if (roots.some((root) => base === root || base.startsWith(root + '/')))
    throw Error('工作树必须在原仓库之外');
  const trees: string[] = [];
  try {
    for (const root of roots) {
      const out = join(await mkdtemp(join(base, 'toagent-')), 'checkout');
      trees.push(out);
      await git(root, 'worktree', 'add', '--detach', out, 'HEAD');
    }
    await verifyCheckouts(roots, trees, home);
    return trees;
  } catch (e) {
    for (const [i, path] of trees.entries()) {
      await git(roots[i], 'worktree', 'remove', '--force', path).catch(() => {});
      await rm(dirname(path), { recursive: true, force: true }).catch(() => {});
    }
    throw e;
  }
}

// Never force removal. A detached commit must be reachable outside this
// checkout, and even ignored files count as user data.
export async function removeCheckouts(roots: string[], trees: string[], home = homedir()) {
  await verifyCheckouts(roots, trees, home);
  for (const path of trees) {
    if (
      (await git(path, 'status', '--porcelain', '--ignored', '--untracked-files=all')) ||
      (await git(path, 'rev-list', '-1', 'HEAD', '--not', '--branches', '--remotes'))
    )
      throw Error('临时工作树仍有改动');
  }
  for (const [i, path] of trees.entries()) {
    await git(roots[i], 'worktree', 'remove', path);
    await rmdir(dirname(path)).catch(() => {});
  }
}

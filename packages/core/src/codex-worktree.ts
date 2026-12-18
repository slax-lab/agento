import type { AppStream } from './stdio';

// Only a new, detached checkout. No guest-controlled ref, command or destination.
// Keep the checkout outside the source tree and out of its untracked files.
export async function newCheckout(stream: AppStream, cwd: string, nonce: string) {
  if (
    !/^\/[^/]+\/.+/.test(cwd) ||
    cwd
      .split('/')
      .slice(1)
      .some((p) => !p || p === '.' || p === '..') ||
    /[\0\r\n\\]/.test(cwd) ||
    !/^[a-f\d-]{36}$/i.test(nonce)
  )
    throw Error('请选择 Git 仓库根目录');
  const git = cwd + '/.git';
  for (const path of [cwd, git]) {
    const meta = await stream.rpc('fs/getMetadata', { path });
    if (!meta.isDirectory || meta.isSymlink) throw Error('仅支持主仓库根目录');
  }
  const parent = cwd.slice(0, cwd.lastIndexOf('/')) + '/agento-' + nonce;
  const path = parent + '/checkout';
  await stream.rpc('fs/createDirectory', { path: parent, recursive: false });
  const result = await stream.rpc(
    'command/exec',
    {
      command: ['git', '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', path, 'HEAD'],
      cwd,
      timeoutMs: 60000,
      outputBytesCap: 4096,
      sandboxPolicy: {
        type: 'workspaceWrite',
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
        writableRoots: [parent, git + '/worktrees'],
      },
    },
    65000,
  );
  if (result.exitCode !== 0) throw Error('创建独立 worktree 失败，请检查仓库权限');
  const file = await stream.rpc('fs/getMetadata', { path: path + '/.git' });
  if (!file.isFile || file.isSymlink) throw Error('无法确认新 worktree');
  return path;
}

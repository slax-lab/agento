// A repository is represented by /owner/name throughout the workspace picker.
// Never interpret a pasted URL as a host to send credentials to.
export function repositoryPath(input: string) {
  const value = input
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/^\//, '')
    .replace(/\/$/, '');
  return /^[\w-]+\/(?!\.\.?$)[\w.-]+$/.test(value) ? '/' + value : '';
}

export function repositoryRoots(cwd: string, roots = [cwd]) {
  if (!roots.length || roots[0] !== cwd || roots.some((p) => !p || repositoryPath(p) !== p))
    throw Error('请选择 GitHub 仓库或填写 owner/repo');
  if (new Set(roots.map((r) => r.toLowerCase())).size !== roots.length)
    throw Error('请选择不同的 GitHub 仓库');
  return roots.map((path) => ({ url: 'https://github.com' + path }));
}

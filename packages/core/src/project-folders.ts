// Device-level picker. Keep this separate from session file previews and
// return only single child names, never file content or host-supplied links.
export type ProjectFolders = { path: string; folders: string[]; truncated: boolean };

export function projectPath(input: unknown) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.length > 4096 ||
    /[\u0000-\u001f]/.test(input) || input.split('/').some(p => p === '..' || p === '.'))
    throw Error('请输入远程设备上的绝对目录');
  return '/' + input.split('/').filter(Boolean).join('/');
}

const compare = new Intl.Collator(undefined, { numeric: true }).compare;

export function projectFolders(path: string, names: unknown[]): ProjectFolders {
  const folders = new Set<string>();
  for (const name of names) {
    if (typeof name !== 'string' || !name || name.length > 255 || /[\u0000-\u001f/]/.test(name) || name === '.' || name === '..') continue;
    folders.add(name);
  }
  return { path: projectPath(path), folders: [...folders].sort(compare).slice(0, 2000), truncated: folders.size > 2000 };
}

export function workspaceRoots(cwd: string, additional: unknown): string[] {
  if (!Array.isArray(additional) || additional.length > 64) throw Error('最多添加 64 个附加项目');
  const roots = [cwd, ...additional].map(projectPath);
  if (roots.includes('/') || new Set(roots).size !== roots.length) throw Error('请选择不同的项目目录，不能使用根目录');
  return roots;
}

export function confirmRoots(expected: string[], actual: unknown) {
  if (!Array.isArray(actual) || actual.length !== expected.length ||
      actual.some((path, i) => path !== expected[i]))
    throw Error('设备未确认全部工作区目录，未发送消息');
}

export type NamedWorkspace = { id: string; name: string; roots: string[] };
export function workspaceName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 || /[\x00-\x1f]/.test(value))
    throw Error('请填写 1 至 100 个字符的工作区名称');
  return value.trim();
}

export function namedWorkspace(id: unknown, name: unknown, paths: unknown): NamedWorkspace {
  if (typeof id !== 'string' || !id || !Array.isArray(paths)) throw Error('工作区信息无效');
  return { id, name: workspaceName(name), roots: workspaceRoots(paths[0], paths.slice(1)) };
}

export function matchWorkspace(items: NamedWorkspace[], name: string, roots: string[], id?: string) {
  const existing = items.find(w => (!id || w.id === id) && w.name === name &&
    w.roots.length === roots.length && w.roots.every((p, i) => p === roots[i]));
  if (id && !existing) throw Error('工作区已变更，请重新选择并确认目录');
  return existing;
}

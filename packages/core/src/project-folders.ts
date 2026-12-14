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

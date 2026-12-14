export const artifactLimit = 8 * 1024 * 1024;
export type ArtifactFile = { dataBase64: string; mime?: string };
export function artifactPath(cwd: string, reference: string): string {
  let path = reference.replace(/^sandbox:/, '').replace(/[:#]L?\d+(?:[-:]\d+)?$/, '');
  if (!cwd.startsWith('/') || /[\0\r\n]/.test(path) || /^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) throw new Error('不支持这个工件地址');
  const normalize = (value: string) => { const parts: string[] = []; for (const p of value.split('/')) { if (!p || p === '.') continue; if (p === '..') parts.pop(); else parts.push(p); } return '/' + parts.join('/'); };
  const root = normalize(cwd); path = normalize(path.startsWith('/') ? path : root + '/' + path);
  if (root === '/' || !path.startsWith(root + '/')) throw new Error('工件不在当前对话的工作目录内');
  return path;
}
export function checkedArtifact(value: ArtifactFile): ArtifactFile {
  if (typeof value.dataBase64 !== 'string' || value.dataBase64.length > Math.ceil(artifactLimit / 3) * 4) throw new Error('工件超过 8 MB 预览上限');
  return value;
}

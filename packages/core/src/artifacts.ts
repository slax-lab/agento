export const artifactLimit = 8 * 1024 * 1024;
export type ArtifactFile = { dataBase64: string; mime?: string };
// `hostScoped` is for hosts that check the session's own workspace roots,
// so a file in an additional directory is not rejected here first.
export function artifactPath(cwd: string, reference: string, hostScoped = false): string {
  let path = reference.replace(/^sandbox:/, '').replace(/[:#]L?\d+(?:[-:]\d+)?$/, '');
  if (!cwd.startsWith('/') || /[\0\r\n]/.test(path) || /^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) throw new Error('不支持这个工件地址');
  const normalize = (value: string) => { const parts: string[] = []; for (const p of value.split('/')) { if (!p || p === '.') continue; if (p === '..') parts.pop(); else parts.push(p); } return '/' + parts.join('/'); };
  const root = normalize(cwd); path = normalize(path.startsWith('/') ? path : root + '/' + path);
  if (root === '/' || path === '/' || (!hostScoped && !path.startsWith(root + '/'))) throw new Error('工件不在当前对话的工作目录内');
  return path;
}
export function checkedArtifact(value: ArtifactFile): ArtifactFile {
  if (typeof value.dataBase64 !== 'string' || value.dataBase64.length > Math.ceil(artifactLimit / 3) * 4) throw new Error('工件超过 8 MB 预览上限');
  return value;
}

// A file can be delivered from outside the project. This only checks the
// shape of a path. The host must also match the exact file to its session.
export function codexDeliveryPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 4096 || /[\\\x00-\x1f\x7f]/.test(path)) return false;
  if (!/^\/(?:Users|home|Volumes|mnt|media|private\/tmp|private\/var\/folders|tmp)\/[^/]+\//.test(path)) return false;
  if (!/\.(?:png|jpe?g|webp|gif|html?|zip|md|pdf|pptx|docx|xlsx|txt|csv)$/i.test(path)) return false;
  return path.split('/').slice(1).every(part => part && !part.startsWith('.'));
}

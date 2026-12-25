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

const host = (name: string) => name.trim().toLowerCase().replace(/\.local$/, '');
const links = /\[[^\]\n]{0,512}\]\(\s*(?:<([^<>\n]+)>|((?:\\.|[^\\()\s]|\([^()\n]*\))+))/g;
// The exact absolute path appears as a Markdown link in an assistant reply.
export function linkedInReply(turns: { items?: { type?: string; text?: unknown }[] }[] | undefined, path: string) {
  for (const t of turns || []) for (const item of t.items || []) {
    if (item.type !== 'assistant_message' || typeof item.text !== 'string' || !item.text.includes('](')) continue;
    for (const m of item.text.matchAll(links)) {
      try { if (decodeURIComponent((m[1] ?? m[2]).split(/[?#]/, 1)[0].replace(/\\([() ])/g, '$1')) === path) return true; }
      catch { /* malformed link */ }
    }
  }
  return false;
}
// Kimi on this computer delivered a single file outside its directories.
export function kimiDelivery(
  session: { provider: string; cwd: string }, device: { provider: string; hostName?: string },
  path: string, turns: Parameters<typeof linkedInReply>[0], relayed: boolean, local: string,
) {
  return session.provider === 'kimi' && device.provider === 'kimi' && !!device.hostName && host(device.hostName) === host(local) &&
    codexDeliveryPath(path) && !path.startsWith(session.cwd.replace(/\/$/, '') + '/') && (relayed || linkedInReply(turns, path));
}

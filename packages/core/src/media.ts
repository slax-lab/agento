import { fromByteArray } from 'base64-js';
import { strToU8 } from 'fflate';
import type { Attachment, SendOptions } from './agent';
import type { AppStream } from './stdio';

export const maxFileSize = 8 * 1024 * 1024;
export function checkBinary(a: Attachment) {
  const data = a.data;
  if (
    !Number.isSafeInteger(a.size) ||
    a.size < 0 ||
    a.size > maxFileSize ||
    typeof data !== 'string' ||
    data.length > Math.ceil(maxFileSize / 3) * 4 ||
    data.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data) ||
    (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) !== a.size
  )
    throw Error('附件大小或编码无效');
  if (!a.name || a.name === '.' || a.name === '..' || /[/\\\x00-\x1f]/.test(a.name) || a.name.length > 255)
    throw Error('附件文件名无效');
  return data;
}

export const binaryFiles = (options?: SendOptions) =>
  (options?.attachments || []).filter((a) => a.text == null && !a.mime.startsWith('image/'));

// This metadata can be replayed by another client. It is never authority to
// open a path or fetch an attachment. Only the sender's scoped receipts are.
export function mediaSuffix(options?: SendOptions, paths: string[] = []) {
  if (!options?.attachments?.length || (!options.mediaId && !paths.length && !binaryFiles(options).length))
    return '';
  const names = options.attachments.map((a) => a.name);
  const meta = JSON.stringify({ id: options.mediaId, names, paths }).replace(/</g, '\\u003c');
  return '\n\n<agent_connect_media>' + meta + '</agent_connect_media>';
}

export function splitMedia(text = '') {
  const names: string[] = [],
    files: { name: string; text: string }[] = [];
  let id = '';
  const plain = text
    .replace(/<agent_connect_media>([^\n]{1,16384}?)<\/agent_connect_media>/g, (raw, json) => {
      try {
        const value = JSON.parse(json);
        if (
          !Array.isArray(value.names) ||
          value.names.length > 8 ||
          value.names.some((n: any) => typeof n !== 'string')
        )
          return raw;
        names.push(...value.names);
        if (typeof value.id === 'string' && /^[a-f0-9-]{36}$/i.test(value.id)) id = value.id;
        return '';
      } catch {
        return raw;
      }
    })
    .replace(/<attachment name=("(?:[^"\\]|\\.)*")>\n?([\s\S]*?)\n?<\/attachment>/g, (raw, name, data) => {
      try {
        files.push({ name: JSON.parse(name), text: data });
        return '';
      } catch {
        return raw;
      }
    });
  return { id, names: names.length ? names : files.map((f) => f.name), files, text: plain.trim() };
}

// Codex owns the session root on the target host. Use a separate subtree,
// never write into its rollout log or trust a path from a message.
export function fileBytes(file: Attachment) {
  if (file.text == null) return checkBinary(file);
  return checkBinary({ ...file, data: fromByteArray(strToU8(file.text)) });
}

export async function stageCodexFiles(
  stream: AppStream,
  options: SendOptions | undefined,
  nonce: () => string,
  threadId: string,
) {
  const files = options?.attachments || [];
  if (!files.length) return [];
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(threadId)) throw Error('无效的会话标识');
  const home = stream.codexHome?.replace(/\/+$/, '');
  if (home && (!home.startsWith('/') || home.split('/').includes('..') || /[\x00-\x1f]/.test(home)))
    throw Error('无效的 Codex 会话目录');
  const data = files.map(fileBytes);
  const token = nonce()
    .replace(/[^a-z0-9-]/gi, '')
    .slice(0, 40);
  if (!token) throw Error('无法生成附件目录');
  const root = home || '/tmp';
  const path = root + (home ? '/sessions/agent-connect/' : '/agent-connect/') + threadId + '/' + token;
  const result = await stream.rpc('fs/createUniqueDirectory', { path, resolveSymlinksThrough: root });
  const dir = result.path;
  if (typeof dir !== 'string' || (dir !== path && dir !== '/private' + path))
    throw Error('远程主机没有创建可用的会话附件目录');
  const paths = [];
  try {
    // A new directory can inherit a 0755 umask. Restrict it before writing.
    const mode = await stream.rpc('command/exec', {
      command: ['/bin/chmod', '700', dir],
      timeoutMs: 10000,
      outputBytesCap: 512,
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [dir],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    });
    if (mode.exitCode !== 0) throw Error('无法保护会话附件目录');
    for (const [i, file] of files.entries()) {
      const path = dir + '/' + (files.length > 1 ? i + 1 + '-' : '') + file.name;
      await stream.rpc('fs/writeFile', { path, dataBase64: data[i] });
      const meta = await stream.rpc('fs/getMetadata', { path });
      if (!meta.isFile || meta.isSymlink || meta.sizeBytes !== file.size) throw Error('远程附件写入不完整');
      paths.push(path);
    }
    return paths;
  } catch (error) {
    await stream.rpc('fs/remove', { path: dir, recursive: true }).catch(() => {});
    throw error;
  }
}

// Only inline data is portable. Never open a provider's localImage path or
// request an arbitrary URL while rendering history.
export function embeddedImages(item: any): { name: string; mime: string; data: string }[] {
  const images: { name: string; mime: string; data: string }[] = [];
  for (const p of [item.images, item.content, item.attachments].filter(Array.isArray).flat()) {
    if (images.length === 8) break;
    const v = p?.source || p;
    const url = typeof v === 'string' ? v : v?.url ?? v?.imageUrl ?? v?.image_url?.url ?? v?.image_url;
    const m = typeof url === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,/i.exec(url);
    const mime = m ? m[1].toLowerCase() : v?.media_type || v?.mime || v?.mediaType || v?.mimeType;
    const data = m ? url.slice(m[0].length) : v?.data;
    if (
      typeof data !== 'string' ||
      !/^image\/(png|jpeg|webp|gif)$/.test(mime) ||
      data.length > Math.ceil(maxFileSize / 3) * 4
    )
      continue;
    const name = typeof p?.name === 'string' && p.name.length <= 240 && !/[\x00-\x1f]/.test(p.name) ? p.name : '';
    if (data) images.push({ name: name || 'image.' + mime.slice(6), mime, data });
  }
  return images;
}

// Only recognized image reads may resolve a path. Free-form tool output (e.g.
// a terminal printing an arbitrary filename) is never a file request.
export function viewedImage(item: any) {
  if (item?.type !== 'tool_call' || item.error || ['failed', 'error'].includes(item.status) || item.outcome === 'failed') return;
  const images = embeddedImages({ images: item.images, content: Array.isArray(item.output) ? item.output : undefined });
  const name = String(item.name || '').split(' · ').at(-1)!;
  let path = item.read_path;
  if (!path && /^(?:查看图片|view_image|imageView|read_image|ReadMediaFile|read_file|Read|read)$/i.test(name)) {
    let args = item.input ?? item.input_text;
    if (typeof args === 'string' && args.trimStart().startsWith('{')) {
      try { args = JSON.parse(args); } catch { args = null; }
    }
    path = typeof args === 'string' ? args : args?.file_path ?? args?.path ?? args?.filePath;
  }
  if (name === '生成图片') path = item.output;
  if (typeof path !== 'string' || path.length > 4096 || /[\x00-\x1f]/.test(path) ||
      !/\.(png|jpe?g|gif|webp)$/i.test(path)) path = undefined;
  if (!path && !images.length) return;
  return { path: path || images[0].name, images };
}

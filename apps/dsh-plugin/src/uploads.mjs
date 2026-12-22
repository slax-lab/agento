import { open, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const fileLimit = 8 * 1024 * 1024,
  messageLimit = 12 * 1024 * 1024;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

async function collect(stream, signal) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    size += chunk.byteLength;
    if (size > fileLimit) throw Error('每个附件最多 8 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
function decodeText(data) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {}
  if (text === undefined || text.includes('\0')) throw Error('当前连接仅支持 UTF-8 文本文件');
  return text;
}

const portable = (provider) => ['codex', 'codex-local', 'kimi', 'kimi-local', 'relay','hermes-web','hermes-local'].includes(provider);
function audioType(name) {
  return new Map([['.wav','audio/wav'],['.mp3','audio/mpeg'],['.ogg','audio/ogg'],['.m4a','audio/mp4'],['.flac','audio/flac']]).get(extname(name).toLowerCase());
}
function fileBody(name, data, provider, audio) {
  const mime = audio ? audioType(name) : undefined;
  if (mime) return {mime,data:data.toString('base64')};
  if (!portable(provider)) return { mime: 'text/plain', text: decodeText(data) };
  if (!/\.(mobileprovision|p12|zip|pdf|gz|docx?|xlsx?|pptx?|bin|plist)$/i.test(name)) {
    try {
      return { mime: 'text/plain', text: decodeText(data) };
    } catch {}
  }
  return { mime: 'application/octet-stream', data: data.toString('base64') };
}

// Only explicit mentions in a new submission can become uploads. Never scan
// history, remote tool results or ordinary absolute paths for local files.
// `inCwd` marks a path that may name a file in the remote project instead.
export function localMentions(text, cwd) {
  const matches = [];
  const pattern =
    /(?:^|[\s，。(（])@(?:"([^"\r\n]+)"|<([^>\r\n]+)>|((?:file:\/\/)?\/[^\s，。！？；、<>")）]+))/gu;
  for (const m of text.matchAll(pattern)) {
    let path = m[1] || m[2] || m[3];
    if (path.startsWith('file://')) {
      try {
        path = fileURLToPath(path);
      } catch {
        continue;
      }
    }
    if (!/^\/(Users|Volumes|private|var\/folders|tmp)\//.test(path) || /[\x00-\x1f]/.test(path) || path.length > 4096)
      continue;
    const inCwd = !!cwd && (path === cwd || path.startsWith(cwd + '/'));
    matches.push({ path, start: m.index + m[0].indexOf('@'), end: m.index + m[0].length, inCwd });
  }
  return matches;
}

async function approveLocal(device, paths) {
  const prompt = '将下列本机文件发送到远程设备「' + device.name + '」？\n\n' + paths.join('\n');
  try {
    const script =
      'on run argv\nreturn button returned of (display dialog (item 1 of argv) with title "Agento" buttons {"取消", "仅发送路径", "发送附件"} default button "发送附件" cancel button "取消")\nend run';
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-e', script, '--', prompt], {
      timeout: 90000,
    });
    return stdout.trim() === '发送附件';
  } catch {
    throw Error('未确认发送本机文件。请使用附件按钮选择文件后重试');
  }
}

// The DSH store owns the bytes. Upload receipts belong to a single conversation and expire.
export class Uploads {
  receipts = new Map();
  constructor(store) {
    this.store = store;
  }
  async exportFile(history, messageId, attachmentId, signal) {
    if (!messageId || !attachmentId) throw Error('附件不存在');
    const message = history?.records.find(r => r.type === 'user/message' && r.data.id === messageId);
    const ref = message?.data.content.find(b => b.type === 'file' && b.attachment.attachmentId === attachmentId)?.attachment;
    if (!ref) throw Error('附件不存在');
    const data = await collect(this.store.readFileStream(ref), signal);
    if (data.length !== ref.bytes) throw Error('附件读取不完整');
    return data;
  }
  async stage(id, features, request) {
    const url = new URL(request.url),
      mime = url.searchParams.get('mediaType'),
      name = url.searchParams.get('name') || 'attachment';
    if (!features.online || features.readOnly) throw Error('当前会话只读或设备离线');
    if (mime ? !features.images || !imageTypes.has(mime) : !features.files)
      throw Error('当前 Agent 不支持这个附件类型');
    if (Number(request.headers.get('content-length')) > fileLimit) throw Error('每个附件最多 8 MB');
    const bytes = await collect(request.body || [], request.signal);
    if (!mime && !portable(features.provider) && !(features.audio && audioType(name))) decodeText(bytes);
    const ref = mime
      ? (await this.store.saveImages([{ name, data: bytes, mediaType: mime }]))[0]
      : await this.store.saveFile({ name, data: bytes });
    request.signal.throwIfAborted();
    const receiptId = randomUUID(),
      now = Date.now();
    for (const [key, r] of this.receipts) if (r.until <= now) this.receipts.delete(key);
    if (this.receipts.size >= 2048) throw Error('待发送附件过多');
    this.receipts.set(receiptId, {
      id,
      ref,
      mime,
      provider: features.provider,
      audio: features.audio,
      size: bytes.length,
      until: now + 3600000,
    });
    return { receiptId, [mime ? 'image' : 'file']: ref };
  }
  reserve(id, parts, requestId) {
    const keys = parts.filter((p) => p.type === 'file').map((p) => p.receiptId);
    const records = keys.map((k) => this.receipts.get(k));
    if (
      new Set(keys).size !== keys.length ||
      records.some((r) => !r || r.id !== id || r.until <= Date.now() || r.owner)
    )
      throw Error('附件已过期、不属于当前会话或正在发送');
    for (const r of records) r.owner = requestId;
    return {
      commit: () => {
        for (const k of keys) this.receipts.delete(k);
      },
      release: () => {
        for (const r of records) if (r.owner === requestId) delete r.owner;
      },
    };
  }
  async parts(id, parts, requestId, resolve = (key) => this.receipts.get(key), provider) {
    const attachments = [],
      blocks = [],
      receipts = [];
    let total = 0;
    for (const part of parts) {
      if (part.type === 'text') continue;
      if (attachments.length >= 8) throw Error('最多添加 8 个附件');
      if (part.type === 'image') {
        if (!imageTypes.has(part.mediaType) || typeof part.data !== 'string') throw Error('图片格式无效');
        const size = Buffer.byteLength(part.data, 'base64');
        if (size > fileLimit || (total += size) > messageLimit) throw Error('附件超过大小限制');
        if (this.store?.saveImages) {
          const [attachment] = await this.store.saveImages([
            { name: part.name || 'image', data: Buffer.from(part.data, 'base64'), mediaType: part.mediaType },
          ]);
          blocks.push({ type: 'image', attachment });
        }
        attachments.push({
          id: requestId + '-' + attachments.length,
          name: part.name || 'image',
          mime: part.mediaType,
          size,
          data: part.data,
        });
        continue;
      }
      const record = part.type === 'file' && resolve(part.receiptId);
      if (!record || record.id !== id || record.until <= Date.now() || receipts.includes(part.receiptId))
        throw Error('附件已过期或不属于这个会话，请重新上传');
      if (record.size > fileLimit) throw Error('每个附件最多 8 MB');
      const { ref, mime } = record;
      const data = mime
        ? Buffer.from((await this.store.readImage(ref)).data)
        : await collect(this.store.readFileStream(ref));
      if (data.length > fileLimit || (total += data.length) > messageLimit) throw Error('附件超过大小限制');
      attachments.push({
        id: part.receiptId,
        name: ref.name,
        size: data.length,
        ...(mime
          ? { mime, data: data.toString('base64') }
          : fileBody(ref.name, data, provider || record.provider, record.audio)),
      });
      blocks.push({ type: mime ? 'image' : 'file', attachment: ref });
      receipts.push(part.receiptId);
    }
    return { attachments, blocks, receipts };
  }
  async includeLocal(text, device, cwd, resolved, approve = approveLocal) {
    if (!device || device.remoteId === 'localhost' || !portable(device.provider)) return text;
    // Two computers can share a username, so a remote home or project
    // directory can contain the same path as a file on this one. Offer such
    // a path only when it is a regular file here; the dialog still lets the
    // sender send the path alone.
    const mentions = [];
    for (const m of localMentions(text, cwd))
      if (!m.inCwd || (await stat(m.path).then((s) => s.isFile(), () => false))) mentions.push(m);
    const paths = [...new Set(mentions.map((m) => m.path))];
    if (!paths.length) return text;
    if (paths.length + resolved.attachments.length > 8) throw Error('最多添加 8 个附件');
    if (!(await approve(device, paths))) return text;
    let total = resolved.attachments.reduce((n, a) => n + a.size, 0);
    for (const path of paths) {
      const name = basename(path);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
        () => {
          throw Error('发送端无法读取「' + name + '」，请用附件按钮选择文件');
        },
      );
      let data;
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > fileLimit) throw Error('请选择 8 MB 以内的普通文件');
        data = await collect(handle.createReadStream({ autoClose: false }));
      } finally {
        await handle.close();
      }
      if ((total += data.length) > messageLimit) throw Error('附件超过大小限制');
      const mime = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
      }[extname(name).toLowerCase()];
      const attachment = mime
        ? (await this.store.saveImages([{ name, mediaType: mime, data }]))[0]
        : await this.store.saveFile({ name, data });
      resolved.attachments.push({
        id: randomUUID(),
        name,
        size: data.length,
        ...(mime ? { mime, data: data.toString('base64') } : fileBody(name, data, device.provider)),
      });
      resolved.blocks.push({ type: mime ? 'image' : 'file', attachment });
    }
    for (const m of mentions.reverse()) text = text.slice(0, m.start) + text.slice(m.end);
    return text.trim() || '请查看附件';
  }
  revoke(id) {
    for (const [key, r] of this.receipts) if (r.id === id) this.receipts.delete(key);
  }
}

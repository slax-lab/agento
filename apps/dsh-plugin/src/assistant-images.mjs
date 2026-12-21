import { agentProfile } from '@agento/core/agent-profiles';
import { createHash, randomUUID } from 'node:crypto';
import { toolImage } from './media-history.mjs';
import { posix } from 'node:path';
import { artifactPath, artifactLimit, codexDeliveryPath } from '@agento/core/artifacts';

import { imageParts, mime, textBlock } from './delivery-links.mjs';
export { imageParts } from './delivery-links.mjs';
const supported = new Set(['deepseek', 'codex', 'codex-local', 'kimi', 'kimi-local', 'opencode', 'hermes-local','hermes-web','opencode-web', 'claude']);
function toolDestination(path, row, native) {
  if (typeof path !== 'string' || path.includes('\\') || /[\x00-\x1f]/.test(path)) return;
  const mediaType = mime[posix.extname(path).slice(1).toLowerCase()];
  if (typeof mediaType !== 'string') return;
  try {
    return { path: artifactPath(row.cwd, path), mediaType };
  } catch {
    if (native && (row.sourceProvider || row.provider) === 'codex' && codexDeliveryPath(path)) return { path, mediaType, delivered: true };
    if (agentProfile(row).protocol === 'codex' && row.remoteId && path.startsWith('/') &&
        path.includes('/' + row.remoteId + '/') && !path.split('/').includes('..'))
      return { path, mediaType, sessionImage: true };
  }
}

export class AssistantImages {
  pending = new Map();
  deliveries = new Map();
  constructor(source) { this.source = source; }

  forget(id) { this.deliveries.delete(id); }

  scope(id, row, create = false) {
    const scope = this.deliveries.get(id);
    if (scope && scope.key === row.id && scope.device === row.deviceId && scope.cwd === row.cwd) return scope;
    if (!create || (row.sourceProvider || row.provider) !== 'codex') return;
    const next = { key: row.id, device: row.deviceId, cwd: row.cwd, paths: new Map(), images: new Map(), reads: new Map() };
    this.deliveries.set(id, next);
    return next;
  }

  grant(id, row, path) {
    const { paths } = this.scope(id, row, true);
    if (!paths.has(path)) paths.set(path, { absolutePath: path, version: randomUUID() });
    if (paths.size > 2048) paths.delete(paths.keys().next().value);
  }

  allows(id, row, path) {
    return (row.sourceProvider || row.provider) === 'codex' && this.scope(id, row)?.paths.has(path);
  }

  async read(id, row, path) {
    const scope = this.scope(id, row);
    if (!scope?.paths.has(path)) throw Error('文件不属于当前对话');
    if (!scope.reads.has(path)) {
      const read = this.source.call('codexFile', { key: row.id, path }).finally(() => scope.reads.delete(path));
      scope.reads.set(path, read);
    }
    const file = await scope.reads.get(path);
    const now = this.source.rows.get(id)?.row;
    if (!now || scope !== this.scope(id, now) || !this.allows(id, now, path) || file.path !== path || this.source.disposed)
      throw Error('文件来源已变化，请刷新');
    return file;
  }

  // Outside-project imageView results can take multiple remote metadata
  // round trips. Let DSH request bytes on display, without delaying text.
  placeholder(id, row, key, target) {
    const { images } = this.scope(id, row);
    const attachmentId = randomUUID();
    images.set(attachmentId, { key, target });
    if (images.size > 512) images.delete(images.keys().next().value);
    return { type: 'image', attachment: {
      attachmentId, name: posix.basename(target.path), mediaType: target.mediaType, bytes: 0, width: 0, height: 0,
    } };
  }

  async attachment(id, attachmentId) {
    const row = this.source.rows.get(id)?.row;
    const scope = row && this.scope(id, row);
    const task = scope?.images.get(attachmentId);
    if (!task || !this.allows(id, row, task.target.path)) return;
    const { key, target } = task;
    if (!this.pending.has(key))
      this.pending.set(key, this.load(id, row, key, target).finally(() => this.pending.delete(key)));
    const block = await this.pending.get(key);
    if (scope !== this.scope(id, row)) throw Error('图片来源已改变');
    return block.attachment;
  }

  async load(id, row, key, target) {
    const { source } = this;
    const { media } = source;
    const current = () => {
      const now = source.rows.get(id)?.row;
      if (!now || now.id !== row.id || now.cwd !== row.cwd || now.deviceId !== row.deviceId || source.disposed)
        throw Error('图片来源已改变');
    };
    await media.open();
    current();
    const saved = media.records.get(key);
    if (saved?.id === id && saved.blocks?.[0]?.type === 'image') {
      media.show(id, saved.blocks);
      return saved.blocks[0];
    }
    const { path, mediaType } = target;
    const file = target.inline ? { path, dataBase64: target.inline }
      : target.delivered ? await this.read(id, row, path)
      : await source.call('studio', { action: 'artifact', key: row.id, path, ...(target.sessionImage && { sessionImage: true }) });
    current();
    if (file.path !== path || !file.dataBase64 || file.dataBase64.length > Math.ceil(artifactLimit / 3) * 4)
      throw Error('图片路径或大小无效');
    const data = Buffer.from(file.dataBase64, 'base64');
    if (!data.length || data.length > artifactLimit) throw Error('图片大小无效');
    const [attachment] = await source.ctx.attachments.saveImages([{ name: posix.basename(path), mediaType, data }]);
    current();
    const block = { type: 'image', attachment };
    await media.remember(id, [block], key);
    return block;
  }

  // Resolve only events that DSH is about to display. The provider's history,
  // cursor and streamed text stay unchanged. Do not block text-only frames.
  project(id, frame) {
    const row = this.source.rows.get(id)?.row;
    if (!row || !supported.has(row.provider === 'relay' ? row.sourceProvider : row.provider)) return frame;
    const records = frame.records || [frame];
    const changes = [];
    for (const [index, record] of records.entries()) {
      const event = record.event;
      const tool = event?.type === 'tool/result' && event.data[toolImage];
      if (tool && !event.data.message.isError) {
        const message = event.data.message;
        // Prefer bytes returned by the tool. A cached path always belongs to
        // the source conversation, never to the computer displaying the UI.
        const targets = tool.images.map((v, i) => ({
          path: String(v.name || 'image-' + i), mediaType: v.mime, inline: v.data,
        }));
        if (!targets.length) {
          const target = toolDestination(tool.path, row, tool.native);
          if (target?.delivered) this.grant(id, row, target.path);
          if (target) targets.push(target);
        }
        const parts = targets.map(target => ({ target, link: tool.path }));
        changes.push({ index, record, event, message, parts, tool });
        continue;
      }
      if (event?.type !== 'assistant/message') continue;
      const message = event.data.message;
      const onLink = (row.sourceProvider || row.provider) === 'codex' && message?.source?.kind === 'model'
        ? path => this.grant(id, row, path) : undefined;
      if (!message?.content?.some(b => b.type === 'text' && b.text?.includes(onLink ? '[' : '!['))) continue;
      const parts = message.content.flatMap(b => b.type === 'text' ? imageParts(b.text, row.cwd, onLink) || [b] : [b]);
      if (parts.some((part, i) => part !== message.content[i])) changes.push({ index, record, event, message, parts });
    }
    if (!changes.length) return frame;
    return this.resolve(id, row, frame, records, changes);
  }

  async resolve(id, row, frame, records, changes) {
    const jobs = [];
    const output = [...records];
    const finalize = [];
    for (const { index, record, event, message, parts, tool } of changes) {
      const content = parts.map(part => part.link ? textBlock(part.target ? part.link : (part.alt || '图片')) : part);
      for (const [i, { target }] of parts.entries()) {
        if (!target) continue;
        const key = 'assistant-' + createHash('sha256').update(JSON.stringify(
          tool ? [id, message.id, 'tool', i, target.path] : [id, message.id, target.path],
        )).digest('hex');
        if (target.delivered) {
          content[i] = this.placeholder(id, row, key, target);
          continue;
        }
        jobs.push(async () => {
          if (!this.pending.has(key)) {
            const task = this.load(id, row, key, target).finally(() => this.pending.delete(key));
            this.pending.set(key, task);
          }
          try {
            const block = await this.pending.get(key);
            if (!expired) content[i] = block;
          } catch { /* keep a clickable file link */ }
        });
      }
      if (!tool) {
        output[index] = { ...record, event: { ...event, data: { ...event.data, message: { ...message, content } } } };
        continue;
      }
      finalize.push(() => {
        const { [toolImage]: _, ...data } = event.data;
        const images = content.filter(b => b.type === 'image');
        const path = tool.path;
        const extra = message.content.filter(b => b.text && b.text !== path && !/^\[图片\](?:\n\[图片\])*$/.test(b.text));
        // DSH's native read_image card derives its path, result envelope and
        // durable image refs from separate fields. Keep the generic fallback readable.
        const result = images.length ? [
          textBlock(`<path>${path}</path>\n<type>image</type>\n<content>\n${images.length} 张图片\n</content>`),
          ...images, ...extra,
        ] : [textBlock(path), ...extra];
        output[index] = { ...record, event: { ...event, data: {
          ...data, meta: { path, ...(images.length && { agentConnectImages: true }) }, message: { ...message, content: result },
        } } };
      });
    }
    // Newest first, with bounded work even for a long, image-heavy history.
    let remaining = 12, expired = false, timer;
    async function worker() {
      while (jobs.length && !expired && remaining-- > 0) await jobs.pop()();
    }
    await Promise.race([
      Promise.all([worker(), worker(), worker()]),
      new Promise(resolve => { timer = setTimeout(resolve, 3000); }),
    ]);
    expired = true;
    clearTimeout(timer);
    for (const apply of finalize) apply();
    return frame.records ? { ...frame, records: output } : output[0];
  }
}

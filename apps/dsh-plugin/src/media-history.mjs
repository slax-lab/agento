import { createHash, randomUUID } from 'node:crypto';
import { embeddedImages, splitMedia, maxFileSize } from '@agento/core/media';

// A provider message may contain arbitrary JSON. Only locally resolved blocks
// can carry a capability to read bytes from DSH.
// Host-only image source. Never accept provider-supplied attachment IDs.
export const toolImage = Symbol('agent-connect-tool-image');
export const mediaBlocks = Symbol('agent-connect-media');
const owner = Symbol('agent-connect-turn');

// A Kimi replay may only contain { kind: 'image', file_id, name, ordinal }.
// Prefer the downloaded content type. Some proxies return generic binary.
function imageType(attachment, file, data) {
  for (const type of [file.mime, attachment.media_type]) {
    const mime = typeof type === 'string' && type.split(';')[0].trim().toLowerCase();
    if (/^image\/(png|jpeg|webp|gif)$/.test(mime)) return mime;
  }
  if (attachment.kind !== 'image') return;
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  const head = data.subarray(0, 12).toString('latin1');
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/webp';
}

export function mediaItems(turns) {
  const items = [];
  for (const t of turns || [])
    for (const item of t.turn?.items || t.items || [])
      if (
        item.type === 'user_message' &&
        (item.images?.length ||
          item.content?.length ||
          item.attachments?.length ||
          /<(attachment name=|agent_connect_media>)/.test(item.text))
      ) {
        item[owner] = t.turn?.turn_id || t.turn_id || t.id;
        items.push(item);
      }
  return items;
}

export class MediaHistory {
  constructor(ctx, shown, download) {
    this.download = download;
    this.ctx = ctx;
    this.shown = shown;
    this.records = new Map();
  }
  async open() {
    if (!this.ctx.storage?.backend) return;
    return (this.ready ??= (async () => {
      const unit = await this.ctx.storage.backend.get('json').kv.open({
        name: 'agent_connect_media',
        version: 1,
        tables: ['receipts'],
        hasGlobal: false,
      });
      this.unit = unit;
      const snapshot = await unit.loadAll();
      this.records = new Map(Object.entries(snapshot.tables.receipts || {}));
    })());
  }
  show(id, blocks) {
    for (const b of blocks) {
      if (b.type !== 'image') continue;
      if (!this.shown.has(id)) this.shown.set(id, new Map());
      this.shown.get(id).set(b.attachment.attachmentId, b.attachment);
    }
  }
  async remember(id, blocks, key = randomUUID()) {
    if (!blocks.length) return;
    await this.open();
    const entry = { id, blocks };
    await this.unit?.putRecord('receipts', key, entry);
    this.records.set(key, entry);
    this.show(id, blocks);
    return key;
  }
  async restore(id, items) {
    let remaining = 8;
    const deadline = Date.now() + 3000;
    // A long initial page can exhaust the network budget. Restore the
    // viewport at the bottom first, without changing transcript order.
    for (const item of items.toReversed()) {
      try {
        const { id: key, files } = splitMedia(item.text);
        if (key || item.attachments?.length) await this.open();
        // Forks carry the original prompt marker, but never inherit access
        // to its DSH attachment IDs. Resolve their own remote files instead.
        const record = key && this.records.get(key);
        const blocks = record?.id === id ? [...record.blocks] : [];
        const resolved = blocks.length > 0;
        if (!resolved) {
          // Older turns and messages from another device can still have
          // self-contained images and text files, even without a receipt.
          const store = this.ctx.attachments;
          let size = 0;
          for (const f of files.slice(0, 8)) {
            const data = Buffer.from(f.text);
            if (
              data.length > maxFileSize ||
              (size += data.length) > 12 * 1024 * 1024 ||
              /[\\/\x00-\x1f]/.test(f.name)
            )
              continue;
            blocks.push({ type: 'file', attachment: await store.saveFile({ name: f.name, data }) });
          }
          for (const image of embeddedImages(item)) {
            const data = Buffer.from(image.data, 'base64');
            if (blocks.length >= 8 || data.length > maxFileSize || (size += data.length) > 12 * 1024 * 1024)
              break;
            const [attachment] = await store.saveImages([{ name: image.name, mediaType: image.mime, data }]);
            blocks.push({ type: 'image', attachment });
          }
        }
        // Some Kimi versions replay only scoped file IDs. Don't follow a URL
        // or hold up a stream indefinitely when these files are unavailable.
        if (!resolved && this.download && Array.isArray(item.attachments)) {
          for (const a of item.attachments.slice(0, 8)) {
            if (blocks.length >= 8 || typeof a?.file_id !== 'string' || !a.file_id || a.size > maxFileSize || a.url?.startsWith('data:'))
              continue;
            // Store a session-scoped reference, never the image bytes or
            // remote credentials. Reopening offline uses DSH's own store.
            const cacheKey = 'kimi-' + createHash('sha256').update(JSON.stringify([id, a.file_id])).digest('hex');
            const cached = this.records.get(cacheKey);
            let saved = cached?.id === id ? cached.blocks[0] : undefined;
            if (!saved && remaining > 0 && deadline > Date.now()) {
              remaining--;
              let timer;
              try {
                const file = await Promise.race([
                  this.download(id, item[owner], item.item_id, a.file_id),
                  new Promise((resolve) => {
                    timer = setTimeout(resolve, deadline - Date.now());
                  }),
                ]);
                if (!file?.dataBase64) continue;
                const data = Buffer.from(file.dataBase64, 'base64');
                if (!data.length || data.length > maxFileSize || (typeof a.size === 'number' && data.length !== a.size))
                  continue;
                const mediaType = imageType(a, file, data);
                const name = a.name || 'attachment',
                  store = this.ctx.attachments;
                if (mediaType)
                  saved = {
                    type: 'image',
                    attachment: (await store.saveImages([{ name, data, mediaType }]))[0],
                  };
                else saved = { type: 'file', attachment: await store.saveFile({ name, data }) };
                await this.remember(id, [saved], cacheKey);
              } catch {
                continue;
              } finally {
                clearTimeout(timer);
              }
            }
            if (saved) blocks.push(saved);
          }
        }
        this.show(id, blocks);
        item[mediaBlocks] = blocks;
      } catch (error) {
        this.ctx.logger?.warn('Agent Connect 附件恢复失败 ' + error.message);
      }
    }
  }
  close() {
    void this.ready
      ?.catch(() => {})
      .then(() => this.unit?.close())
      .catch(() => {});
  }
}

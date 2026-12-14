import { randomUUID } from 'node:crypto';
import { embeddedImages, splitMedia, maxFileSize } from '@agento/core/media';

// A provider message may contain arbitrary JSON. Only locally resolved blocks
// can carry a capability to read bytes from DSH.
// Host-only image source. Never accept provider-supplied attachment IDs.
export const toolImage = Symbol('agent-connect-tool-image');
export const mediaBlocks = Symbol('agent-connect-media');
const owner = Symbol('agent-connect-turn');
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
    this.cache = new Map();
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
    for (const item of items) {
      try {
        const { id: key, files } = splitMedia(item.text);
        if (key) await this.open();
        const record = key && this.records.get(key);
        const blocks = record?.id === id ? record.blocks : [];
        if (!blocks.length) {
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
        if (!record && this.download && Array.isArray(item.attachments)) {
          for (const a of item.attachments.slice(0, 8)) {
            if (blocks.length >= 8 || !a?.file_id || a.size > maxFileSize || a.url?.startsWith('data:'))
              continue;
            const cacheKey = JSON.stringify([id, a.file_id]);
            let saved = this.cache.get(cacheKey);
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
                if (data.length > maxFileSize || (typeof a.size === 'number' && data.length !== a.size))
                  continue;
                const name = a.name || 'attachment',
                  store = this.ctx.attachments;
                if (/^image\/(png|jpeg|webp|gif)$/.test(a.media_type))
                  saved = {
                    type: 'image',
                    attachment: (await store.saveImages([{ name, data, mediaType: a.media_type }]))[0],
                  };
                else saved = { type: 'file', attachment: await store.saveFile({ name, data }) };
                if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value);
                this.cache.set(cacheKey, saved);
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

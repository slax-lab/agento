import type { Attachment } from '@agento/core/agent';

// WebSocket preserves send order. The host appends each chunk synchronously;
// bound outstanding acknowledgements so slower links don't stall after every chunk.
export async function uploadAttachments(request: (method: string, params: any) => Promise<any>, key: string, attachments: Attachment[], progress: (percent: number) => void) {
  const total = attachments.reduce((n, a) => n + (a.text ?? a.data ?? '').length, 0);
  if (total > 16 * 1024 * 1024) throw Error('附件合计过大，请分批发送');
  let sent = 0;
  for (const a of attachments) {
    const field = a.text != null ? 'text' : 'data', content = a[field] || '';
    const size = 40000;
    for (let start = 0; start < content.length || !start; start += 4 * size) {
      const batch = [];
      for (let offset = start; offset < start + 4 * size && (offset < content.length || !offset); offset += size) {
        const chunk = content.slice(offset, offset + size);
        batch.push(request('attachment', { key, id: a.id, name: a.name, mime: a.mime, size: a.size, field, offset, total: content.length, chunk }));
        sent += chunk.length;
      }
      const results = await Promise.allSettled(batch);
      const failed = results.find(r => r.status === 'rejected');
      if (failed) throw failed.reason;
      progress(total ? Math.floor(sent * 100 / total) : 100);
    }
  }
  return attachments.map(a => a.id);
}

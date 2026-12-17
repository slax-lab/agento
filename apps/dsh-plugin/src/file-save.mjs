import { previewAddress } from './visual-document.mjs';

// The Desktop download adapter may infer text/plain for an untyped Blob.
// Use the original suffix, never the transport Content-Type or the viewer.
const types = new Map(Object.entries({
  html: 'text/html', htm: 'text/html', zip: 'application/zip', pdf: 'application/pdf',
  md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}));

/** @param {{sid: string, absolutePath?: string, html?: string, attachment?: {name: string, messageId: string, attachmentId: string}}} file */
export async function saveFile(actions, files, file, picker = globalThis.showSaveFilePicker) {
  const { sid, absolutePath, html, attachment } = file;
  if (!sid?.startsWith('agent-connect-')) throw Error('无效的会话');
  const name = (attachment?.name || absolutePath).split(/[\\/]/).at(-1);
  const suffix = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
  const mediaType = types.get(suffix) || '';
  const url = attachment
    ? '/api/agent-connect/saveAttachment?' + new URLSearchParams({
        sessionId: sid, messageId: attachment.messageId, attachmentId: attachment.attachmentId,
      })
    : previewAddress(sid, absolutePath);
  const source = {
    name, url, mediaType,
    async read(signal) {
      if (attachment) {
        const response = await fetch(url, { method: 'POST', signal });
        if (!response.ok) throw Error('无法读取该消息的附件');
        return new Blob([await response.arrayBuffer()], { type: mediaType });
      }
      if (html !== undefined) return new Blob([html], { type: 'text/html' });
      const result = await files.readBytes(sid, absolutePath, {}, signal);
      if (!result.ok) throw Error(result.error?.message || '读取文件失败');
      const { data, eof, offset, bytes } = result.value;
      if (!eof || offset !== 0 || !data || (bytes != null && bytes !== data.byteLength))
        throw Error('文件读取不完整');
      return new Blob([new Uint8Array(data)], { type: mediaType });
    },
  };
  // A user-selected destination keeps HTML out of Chromium's automatic
  // download naming. Open during the gesture, but never truncate on read failure.
  if (actions.canSaveAs && mediaType === 'text/html' && typeof picker === 'function') {
    let handle;
    try {
      handle = await picker.call(globalThis, {
        suggestedName: name, types: [{ description: 'HTML', accept: { [mediaType]: ['.' + suffix] } }],
      });
    } catch (e) {
      if (e.name === 'AbortError') return { status: 'cancelled' };
      if (!['SecurityError', 'NotSupportedError'].includes(e.name)) throw e;
    }
    if (handle) {
      const blob = await source.read(new AbortController().signal);
      const writer = await handle.createWritable();
      try {
        await writer.write(blob);
        await writer.close();
      } catch (e) {
        await writer.abort().catch(() => {});
        throw e;
      }
      return { status: 'saved' };
    }
  }
  return actions.save(source, actions.canSaveAs ? 'saveAs' : 'download');
}

// Keep DSH's translated menu entry and ordering. Only swap the callback for
// imported file links. The native file menu may also have timed out or failed.
export function fileMenuItems(items, remote) {
  const save = items.find(i => i.id === 'agent-connect.file/saveAs' || i.id === 'agent-connect.file/download');
  if (!save) return items;
  const native = 'file-actions.file/' + save.id.split('/')[1];
  const found = items.some(i => i.id === native);
  return items.filter(i => !(found && i === save) &&
    !(remote && ['open-in-app.file/open', 'open-in-app.file/reveal'].includes(i.id)))
    .map(i => i.id === native ? { ...i, id: save.id, disabled: false } : i);
}

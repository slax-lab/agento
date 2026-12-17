import { previewAddress } from './visual-document.mjs';

/** @param {{sid: string, absolutePath?: string, html?: string, attachment?: {name: string, messageId: string, attachmentId: string}}} file */
export function saveFile(actions, files, file) {
  const { sid, absolutePath, html, attachment } = file;
  if (!sid?.startsWith('agent-connect-')) throw Error('无效的会话');
  const name = (attachment?.name || absolutePath).split(/[\\/]/).at(-1);
  const url = attachment
    ? '/api/agent-connect/saveAttachment?' + new URLSearchParams({
        sessionId: sid, messageId: attachment.messageId, attachmentId: attachment.attachmentId,
      })
    : previewAddress(sid, absolutePath);
  return actions.save({
    name, url,
    async read(signal) {
      if (attachment) {
        const response = await fetch(url, { method: 'POST', signal });
        if (!response.ok) throw Error('无法读取该消息的附件');
        // DSH replaces the original suffix with .bin for application/octet-stream.
        return new Blob([await response.arrayBuffer()]);
      }
      // Export the original source, never the sandbox's injected scripts or styles.
      if (html !== undefined) return new Blob([html], { type: 'text/html' });
      const result = await files.readBytes(sid, absolutePath, {}, signal);
      if (!result.ok) throw Error(result.error?.message || '读取文件失败');
      const { data, eof, offset, bytes } = result.value;
      if (!eof || offset !== 0 || !data || (bytes != null && bytes !== data.byteLength))
        throw Error('文件读取不完整');
      return new Blob([new Uint8Array(data)], { type: /\.zip$/i.test(name) ? 'application/zip' : '' });
    },
  }, actions.canSaveAs ? 'saveAs' : 'download');
}

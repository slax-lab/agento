import type { Attachment } from '@agento/core/agent';

// Upload and submit on the same live session. Never retry a lost prompt.submit.
export async function submitHermes(
  rpc: (method: string, args: Record<string, unknown>) => Promise<any>,
  text: string,
  attachments: Attachment[],
  submit: (prompt: string) => Promise<void>,
) {
  const staged: string[] = [];
  const refs: string[] = [];
  try {
    for (const a of attachments) {
      const name =
        a.name
          .split(/[\\/]/)
          .at(-1)
          ?.replace(/\p{Cc}/gu, '') || 'file';
      const data = a.data || (a.text != null ? Buffer.from(a.text).toString('base64') : undefined);
      if (data == null) throw Error('附件缺少内容，请重新选择');
      if (a.mime.startsWith('image/')) {
        const image = await rpc('image.attach_bytes', { content_base64: data, filename: name });
        if (!image?.attached || !image.path) throw Error('Hermes 未确认图片上传');
        staged.push(image.path);
      } else {
        const mime = /^[\w.+-]+\/[\w.+-]+$/.test(a.mime) ? a.mime : 'application/octet-stream';
        const file = await rpc('file.attach', { data_url: 'data:' + mime + ';base64,' + data, name });
        if (!file?.attached || !file.ref_text?.startsWith('@file:') || /[\r\n]/.test(file.ref_text))
          throw Error('Hermes 未确认文件上传');
        refs.push(file.ref_text);
      }
    }
    await submit([text, ...refs].filter(Boolean).join('\n'));
  } catch (error) {
    const results = await Promise.allSettled(staged.map(async (path) => rpc('image.detach', { path })));
    if (results.some((result) => result.status === 'rejected' || result.value?.detached !== true))
      throw Error('未能确认清空远端图片，请在 Hermes 中检查后再发送');
    throw error;
  }
}

// Like DSH file tabs, keep the Session id even when the remote path is absolute.
export function previewAddress(sid, path) {
  return 'dsh-resource://file/session/' + encodeURIComponent(sid) + '/' +
    path.split('/').map(part => encodeURIComponent(part).replace(/%3A/gi, ':')).join('/');
}

export async function readVisual(files, sid, path, signal) {
  if (!sid?.startsWith('agent-connect-') || !/^\/(?!\/)[^\0\r\n\\]+\.html?$/i.test(path))
    throw Error('无效的预览地址');
  const result = await files.readBytes(sid, path, {}, signal);
  signal.throwIfAborted();
  if (!result.ok) throw Error(result.error?.message || '读取文件失败');
  const { data, eof, offset } = result.value;
  if (!eof || offset !== 0 || !data?.byteLength) throw Error('文件为空或读取不完整');
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}

// Only the height comes back. No application services or file loading
// callbacks are exposed to the isolated document.
export function visualDocument(html, style) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${style}</style>
<script>
addEventListener('DOMContentLoaded',()=>{
  let last;
  new ResizeObserver(()=>{
    const height=Math.ceil(document.body.getBoundingClientRect().height);
    if(height>0 && height!==last) parent.postMessage({type:'ac-visual-height',height},'*');
    last=height;
  }).observe(document.body);
},{once:true})
</script>` + html;
}

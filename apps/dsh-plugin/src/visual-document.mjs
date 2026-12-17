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
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
}

// The sandbox may resize, dismiss or save state for its own preview only.
export function handleVisualMessage(dialog, frame, event, saveState) {
  if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
  if (event.data?.type === 'ac-visual-state') {
    saveState?.(event.data.state);
    return;
  }
  if (event.data?.type === 'ac-visual-dismiss') {
    closeVisual(dialog);
    return;
  }
  if (event.data?.type !== 'ac-visual-height') return;
  const height = event.data.height;
  if (Number.isSafeInteger(height) && height > 0)
    frame.style.setProperty('--ac-visual-height', Math.max(80, Math.min(1100, height)) + 'px');
}

// Keep the iframe mounted and reserve its place in the transcript while the
// dialog is in the top layer. Native modal state owns all dismissal paths.
export function openVisual(dialog) {
  if (!dialog?.open || dialog.matches(':modal')) return;
  dialog.parentElement.style.height = dialog.offsetHeight + 'px';
  dialog.close();
  dialog.showModal();
  dialog.querySelector('[data-visual-action="close"]').focus({ preventScroll: true });
}

export function closeVisual(dialog) {
  if (!dialog?.matches(':modal')) return;
  dialog.close();
  dialog.show();
  dialog.parentElement.style.removeProperty('height');
  dialog.querySelector('[data-visual-action="expand"]').focus({ preventScroll: true });
}

export function onBackdrop(event) {
  const dialog = event.currentTarget;
  if (dialog !== event.target || !dialog.matches(':modal')) return false;
  const { left, right, top, bottom } = dialog.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

export function visualDocument(html, style, state = null) {
  // The state is untrusted JSON. Never allow a literal closing script tag.
  const saved = JSON.stringify(state ?? 'null').replaceAll('<', '\\u003c');
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${style}</style>
<script>
window.openai = {
  widgetState: JSON.parse(${saved}),
  async setWidgetState(value) {
    const state = JSON.stringify(value);
    if (!state || state.length > 32768) return;
    this.widgetState = value;
    parent.postMessage({type:'ac-visual-state',state},'*');
  }
};
addEventListener('keydown',event=>{
  if(event.isTrusted && event.key==='Escape' && !event.isComposing && !event.repeat)
    parent.postMessage({type:'ac-visual-dismiss'},'*');
},true);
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

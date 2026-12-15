import React, { useEffect, useRef, useState } from 'react';
import frameStyles from './visual-frame.css';
import { closeVisual, handleVisualMessage, onBackdrop, openVisual, previewAddress, visualDocument } from './visual-document.mjs';
import { PreviewCache } from './visual-cache.mjs';

function IconButton({ label, path, onClick, action }) {
  return (
    <button type="button" data-visual-action={action} title={action === 'close' ? label + ' (Esc)' : label}
      aria-label={label} aria-keyshortcuts={action === 'close' ? 'Escape' : undefined} onClick={onClick}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d={path} />
      </svg>
    </button>
  );
}

function previewError(error) {
  const message = error?.message || '';
  if (/ENOENT|not found|no such file|HTTP 404/i.test(message)) return '找不到原文件，可能已被移动或删除';
  if (/离线|offline|disconnect/i.test(message)) return '设备离线，请在重新连接后重试';
  if (/EACCES|permission denied/i.test(message)) return '没有权限读取此文件';
  if (error instanceof TypeError && /encoded data/i.test(message)) return '文件不是有效的 UTF-8 文本';
  return message || '读取文件失败';
}

function Preview({ sid, path, cache, sidebar, wide }) {
  const panel = useRef(null), frame = useRef(null);
  const backdropPress = useRef(false);
  const [visible, show] = useState(() => !window.IntersectionObserver);
  const [revision, refresh] = useState(0), [state, setState] = useState({});
  const name = path.split('/').at(-1);
  useEffect(() => {
    if (!window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        show(true);
      }
    }, { rootMargin: '240px' });
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url, preview;
    cache.read(sid, path, revision > 0, signal).then(({ doc, offline }) => {
      if (signal.aborted) return;
      preview = doc;
      url = URL.createObjectURL(new Blob([visualDocument(doc.html, frameStyles, doc.state)], { type: 'text/html' }));
      setState({ url, offline });
    }).catch(error => {
      if (!signal.aborted) setState({ error: previewError(error) });
    });
    const receive = event => handleVisualMessage(panel.current, frame.current, event, value => cache.save(preview, value));
    window.addEventListener('message', receive);
    return () => {
      controller.abort();
      window.removeEventListener('message', receive);
      if (url) URL.revokeObjectURL(url);
    };
  }, [sid, path, visible, revision, cache]);

  function reload() {
    setState({});
    refresh(n => n + 1);
  }

  function dismiss() {
    closeVisual(panel.current);
  }

  return (
    <div className="ac-visual-host">
      <dialog ref={panel} open className="ac-visual" data-wide={wide} aria-label={name}
        onCancel={event => { event.preventDefault(); dismiss(); }}
        onPointerDown={event => { backdropPress.current = onBackdrop(event); }}
        onClick={event => {
          if (backdropPress.current && onBackdrop(event)) dismiss();
          backdropPress.current = false;
        }}>
        <div className="ac-visual-bar">
          <span title={path}>{name}</span>
          {state.offline && <small>离线缓存</small>}
          <IconButton label="重新加载预览" path="M20 6v5h-5M20 11a8 8 0 1 0-1.8 6" onClick={reload} />
          {sidebar?.openResource && <IconButton label="在侧栏打开文件" path="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm9 0v16"
            onClick={() => { dismiss(); sidebar.openResource(previewAddress(sid, path)); }} />}
          <IconButton label="放大预览" action="expand" path="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"
            onClick={() => openVisual(panel.current)} />
          <IconButton label="关闭预览" action="close" path="M5 5l14 14M19 5 5 19" onClick={dismiss} />
        </div>
        {state.url ? <iframe title={name} ref={frame} src={state.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />
          : <div className="ac-visual-status" role="status">{state.error ? <>
            <span>无法预览 · {state.error}</span>
            <button type="button" onClick={reload}>重试</button>
          </> : '正在加载预览…'}</div>}
      </dialog>
    </div>
  );
}

function VisualFence({ code, meta, streaming, children, sid, cache, sidebar }) {
  if (!sid?.startsWith('agent-connect-') || !/^\/(?!\/)[^\0\r\n\\]+\.html?$/i.test(code)) return children;
  if (streaming) return <div className="ac-visual-status">正在生成预览…</div>;
  return <Preview key={sid + ':' + code} sid={sid} path={code} cache={cache} sidebar={sidebar} wide={meta === 'wide'} />;
}

function DownloadArchive({ sid, absolutePath, files, actions }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!sid?.startsWith('agent-connect-') || !/\.zip$/i.test(absolutePath)) return null;
  async function download() {
    setBusy(true);
    setError('');
    try {
      const mediaType = 'application/zip';
      await actions.save({
        name: absolutePath.split('/').at(-1), url: previewAddress(sid, absolutePath), mediaType,
        async read(signal) {
          const result = await files.readBytes(sid, absolutePath, {}, signal);
          if (!result.ok) throw Error(result.error?.message || '读取文件失败');
          if (!result.value.eof || result.value.offset !== 0) throw Error('文件读取不完整');
          return new Blob([new Uint8Array(result.value.data)], { type: mediaType });
        },
      }, 'download');
    } catch (e) { setError(previewError(e)); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" disabled={busy} onClick={download}>{busy ? '正在下载…' : '下载 ZIP'}</button>
    {error && <small role="alert">{error}</small>}
  </>;
}

export function registerVisuals(ctx) {
  ctx.inject(['fileActions'], c => c.slots.inject('sidebar.right.tab.document.unpreviewable', () =>
    c.slots.register({
      name: 'sidebar.right.tab.document.unpreviewable', id: 'agent-connect-archive',
      inject: sid => ({ sid, files: c.remote.workspaceFiles, actions: c.fileActions }),
    }, DownloadArchive)));
  const cache = new PreviewCache(ctx.remote.workspaceFiles), sidebar = ctx.sidebarRight;
  ctx.effect(() => () => cache.close());
  ctx.slots.inject('conversation.chat.markdown.fence', () =>
    ctx.slots.register({
      name: 'conversation.chat.markdown.fence',
      key: 'agent-connect-visualize',
      id: 'dsh-agent-connect/visualize',
      inject: sid => ({ sid, cache, sidebar }),
    }, VisualFence));
}

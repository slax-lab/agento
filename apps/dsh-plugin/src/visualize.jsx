import React, { useEffect, useRef, useState } from 'react';
import frameStyles from './visual-frame.css';
import { previewAddress, readVisual, visualDocument } from './visual-document.mjs';

function IconButton({ label, path, onClick }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick}>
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

function Preview({ sid, path, files, sidebar, wide }) {
  const panel = useRef(null), frame = useRef(null);
  const [visible, show] = useState(() => !window.IntersectionObserver), [large, expand] = useState(false);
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
    let url;
    readVisual(files, sid, path, signal).then(html => {
      if (signal.aborted) return;
      url = URL.createObjectURL(new Blob([visualDocument(html, frameStyles)], { type: 'text/html' }));
      setState({ url });
    }).catch(error => {
      if (!signal.aborted) setState({ error: previewError(error) });
    });
    function resize(event) {
      const element = frame.current;
      if (!element || event.source !== element.contentWindow || event.data?.type !== 'ac-visual-height') return;
      const height = event.data.height;
      if (Number.isSafeInteger(height) && height > 0)
        element.style.setProperty('--ac-visual-height', Math.max(80, Math.min(1100, height)) + 'px');
    }
    window.addEventListener('message', resize);
    return () => {
      controller.abort();
      window.removeEventListener('message', resize);
      if (url) URL.revokeObjectURL(url);
    };
  }, [sid, path, visible, revision, files]);

  function reload() {
    setState({});
    refresh(n => n + 1);
  }

  function toggle() {
    // Keep the same browsing context (including selections) when expanding.
    const dialog = panel.current;
    dialog.close();
    if (large) dialog.show();
    else dialog.showModal();
    expand(!large);
  }
  return (
    <dialog ref={panel} open className="ac-visual" data-wide={wide}
      aria-label={name} onCancel={e => { e.preventDefault(); if (large) toggle(); }}>
      <div className="ac-visual-bar">
        <span title={path}>{name}</span>
        <IconButton label="重新加载预览" path="M20 6v5h-5M20 11a8 8 0 1 0-1.8 6" onClick={reload} />
        {sidebar?.openResource && <IconButton label="在侧栏打开文件" path="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm9 0v16"
          onClick={() => { if (large) toggle(); sidebar.openResource(previewAddress(sid, path)); }} />}
        <IconButton label={large ? '收起预览' : '放大预览'}
          path={large ? 'M4 9h5V4m6 0v5h5m0 6h-5v5M9 20v-5H4' : 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5'}
          onClick={toggle} />
      </div>
      {state.url ? <iframe title={name} ref={frame} src={state.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />
        : <div className="ac-visual-status" role="status">{state.error ? <>
          <span>无法预览 · {state.error}</span>
          <button type="button" onClick={reload}>重试</button>
        </> : '正在加载预览…'}</div>}
    </dialog>
  );
}

function VisualFence({ code, meta, streaming, children, sid, files, sidebar }) {
  if (!sid?.startsWith('agent-connect-') || !/^\/(?!\/)[^\0\r\n\\]+\.html?$/i.test(code)) return children;
  if (streaming) return <div className="ac-visual-status">正在生成预览…</div>;
  return <Preview key={sid + ':' + code} sid={sid} path={code} files={files} sidebar={sidebar} wide={meta === 'wide'} />;
}

export function registerVisuals(ctx) {
  const files = ctx.remote.workspaceFiles, sidebar = ctx.sidebarRight;
  ctx.slots.inject('conversation.chat.markdown.fence', () =>
    ctx.slots.register({
      name: 'conversation.chat.markdown.fence',
      key: 'agent-connect-visualize',
      id: 'dsh-agent-connect/visualize',
      inject: sid => ({ sid, files, sidebar }),
    }, VisualFence));
}

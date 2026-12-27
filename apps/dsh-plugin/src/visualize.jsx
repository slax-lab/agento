import { enabled, featureScope } from './enhancements.mjs';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flowSource, renderFlow } from './flowchart.mjs';
import { saveFile } from './file-save.mjs';
import { workspaceClient } from './workspace-access.mjs';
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

function Preview({ options, sid, path, cache, sidebar, ctx, wide }) {
  const download = useSyncExternalStore(options.subscribe, () => enabled(options.getSnapshot(), 'download'));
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
      setState({ url, offline, html: doc.html });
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
          {download && state.url && <SaveButton ctx={ctx} sid={sid} absolutePath={path} html={state.html} />}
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

function VisualFence({ options, code, meta, streaming, children, sid, cache, sidebar, ctx }) {
  if (!sid?.startsWith('agent-connect-') || !/^\/(?!\/)[^\0\r\n\\]+\.html?$/i.test(code)) return children;
  if (streaming) return <div className="ac-visual-status">正在生成预览…</div>;
  return <Preview options={options} ctx={ctx} key={sid + ':' + code} sid={sid} path={code} cache={cache} sidebar={sidebar} wide={meta === 'wide'} />;
}

async function saveOriginal(ctx, actions, file) {
  try {
    const result = await saveFile(actions, workspaceClient(ctx), file);
    if (result.status !== 'cancelled')
      ctx.contextMenus.notify(result.status === 'requested' ? '已开始下载' : '文件已保存', true);
  } catch (error) {
    ctx.contextMenus.notify(previewError(error), false);
  }
}

function SaveButton({ ctx, sid, absolutePath, attachment, html, text }) {
  const [busy, setBusy] = useState(false);
  if (!sid?.startsWith('agent-connect-')) return null;
  const actions = ctx.get('fileActions');
  if (!actions) return null;
  const label = actions.canSaveAs ? '另存为' : '下载';
  const title = label + ' · ' + (attachment?.name || absolutePath.split('/').at(-1));
  async function save() {
    setBusy(true);
    try {
      await saveOriginal(ctx, actions, { sid, absolutePath, html, attachment });
    } finally { setBusy(false); }
  }
  return <button type="button" className="ac-save-file" disabled={busy} onClick={save}
    title={title} aria-label={title} aria-busy={busy}>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
    </svg>
    {text && <span>{busy ? '正在读取…' : text === 'name' ? title : label}</span>}
  </button>;
}

export function registerVisuals(ctx, options) {
  featureScope(ctx, options, 'flowchart', scope => {
    for (const key of ['mermaid', 'flowchart', 'graph']) {
      scope.slots.inject('conversation.chat.markdown.fence', () => scope.slots.register({
        name: 'conversation.chat.markdown.fence', key, id: 'dsh-agent-connect/' + key,
        inject: () => ({ language: key }),
      }, FlowFence));
    }
  });
  featureScope(ctx, options, 'download', registerDownloads);
  featureScope(ctx, options, 'preview', scope => registerPreview(scope, options));
}
function registerDownloads(ctx) {
  ctx.inject(['fileActions'], c => {
    c.effect(() => c.contextMenus.register({
      id: 'agent-connect.file', target: 'file', order: 201,
      resolve: ({ sessionId: sid, path }) => {
        if (!sid?.startsWith('agent-connect-') || !path?.startsWith('/')) return [];
        const picker = c.fileActions.canSaveAs;
        return [{
          id: picker ? 'saveAs' : 'download', label: picker ? '另存为…' : '下载',
          icon: { key: picker ? 'file-actions.save' : 'file-actions.download' },
          run: () => saveOriginal(c, c.fileActions, { sid, absolutePath: path }),
        }];
      },
    }));
    for (const name of ['sidebar.right.tab.document.actions', 'sidebar.right.tab.document.unpreviewable']) {
      c.slots.inject(name, () => c.slots.register({
        name, id: 'agent-connect-save-file',
        inject: sid => ({ sid, ctx: c, text: name.endsWith('.unpreviewable') }),
      }, SaveButton));
    }
    c.slots.inject('conversation.chat.user.before', () => c.slots.register({
      name: 'conversation.chat.user.before',
      inject: sid => ({ sid }),
      select: ({ kind, source }) => {
        const files = source?.agentConnectFiles;
        return kind === 'user' && Array.isArray(files) && files.length &&
          files.every(f => typeof f?.name === 'string' && f.attachmentId && f.messageId) ? { files } : null;
      },
    }, function AttachmentActions({ sid, matched: { files } }) {
      if (!sid?.startsWith('agent-connect-')) return null;
      return <div className="ac-save-attachments">{files.map((file, i) =>
        <SaveButton key={i} ctx={c} sid={sid} attachment={file} text={files.length > 1 ? 'name' : true} />
      )}</div>;
    }));
  });
}
function registerPreview(ctx, options) {
  const cache = new PreviewCache(workspaceClient(ctx)), sidebar = ctx.sidebarRight;
  ctx.effect(() => () => cache.close());
  ctx.slots.inject('conversation.chat.markdown.fence', () =>
    ctx.slots.register({
      name: 'conversation.chat.markdown.fence',
      key: 'agent-connect-visualize',
      id: 'dsh-agent-connect/visualize',
      inject: sid => ({ options, sid, cache, sidebar, ctx }),
    }, VisualFence));
}

function FlowFence({ language, code, streaming, children }) {
  const source = flowSource(language, code, streaming);
  return source ? <FlowPreview key={source} source={source}>{children}</FlowPreview> : children;
}

function FlowPreview({ source, children }) {
  const panel = useRef(null);
  const [url, setUrl] = useState();
  const [raw, setRaw] = useState(false);
  const [failed, fail] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let blob;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const color = getComputedStyle(panel.current).color.match(/\d+/g);
      const dark = color ? Number(color[1]) > 145 : matchMedia('(prefers-color-scheme:dark)').matches;
      renderFlow(source, dark, controller.signal).then(svg => {
        if (controller.signal.aborted) return;
        blob = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        setUrl(blob);
      }).catch(() => { if (!controller.signal.aborted) fail(true); });
    }, { rootMargin: '180px' });
    observer.observe(panel.current);
    return () => {
      observer.disconnect();
      controller.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [source]);
  if (failed) return children;
  const dismiss = () => closeVisual(panel.current);
  return <div className="ac-visual-host">
    <dialog open ref={panel} className="ac-visual ac-flow" aria-label="流程图"
      onCancel={event => { event.preventDefault(); dismiss(); }}
      onClick={event => { if (onBackdrop(event)) dismiss(); }}>
      <div className="ac-visual-bar">
        <span>流程图</span>
        <button type="button" onClick={() => setRaw(!raw)}>{raw ? '图表' : '源码'}</button>
        <IconButton label="放大流程图" action="expand" path="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"
          onClick={() => openVisual(panel.current)} />
        <IconButton label="关闭预览" action="close" path="M5 5l14 14M19 5 5 19" onClick={dismiss} />
      </div>
      <div className="ac-flow-body">{raw ? children : url ?
        <img src={url} alt="Mermaid 流程图" onError={() => fail(true)} /> :
        <div className="ac-visual-status">正在绘制流程图…</div>}</div>
    </dialog>
  </div>;
}

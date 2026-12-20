import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { rpc } from './requests.jsx';

export function RewindAction({ enabled, ...props }) {
  return useSyncExternalStore(enabled.subscribe, enabled.getSnapshot) ? <RewindButton {...props} /> : null;
}

function emptyDraft(input) {
  const state = input.state.getSnapshot();
  return state.phase === 'plain' && !state.draft && !state.attachmentIds.length && !state.occurrences.length;
}

// Archiving can unmount the source button before the response arrives.
// Use the replacement's binding and a fresh insertion point, never the old editor.
async function openReplacement(ctx, source, result, text) {
  const { childId } = result;
  const current = () => Object.values(ctx.sessions.list.getSnapshot().byId).find(row => row.retainedBy?.mainView)?.id;
  if (!ctx.sessions.list.getSnapshot().byId[childId]) await ctx.sessions.refresh();
  const viewed = current();
  if (viewed && viewed !== source && viewed !== childId) return;
  ctx.uiWorkspace.openSession(childId);
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    const active = current();
    if (active && active !== childId && active !== source) return;
    const binding = ctx.sessions.binding(childId);
    if (!binding || active !== childId) continue;
    const input = ctx.conversation.input.for(binding.ctx);
    if (text && emptyDraft(input)) {
      if (input.actions.insertText(text, input.actions.captureInsertion())) input.focus();
      else input.notify('info', '已撤回，原文可在归档会话中查看');
    }
    if (result.warning) input.notify('error', result.warning);
    return;
  }
}

function Confirmation({ ctx, sid, messageId, close }) {
  const dialog = useRef(null), pending = useRef(false);
  const [preview, show] = useState(), [error, fail] = useState(''), [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState(false);
  useEffect(() => {
    const node = dialog.current, controller = new AbortController();
    node.showModal();
    rpc('tools', { action: 'rewindPreview', sessionId: sid, messageId }, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        const input = ctx.conversation.input.for(ctx.sessions.binding(sid).ctx);
        const span = data.text && emptyDraft(input) ? input.actions.captureInsertion() : null;
        show({ ...data, input, span });
        setRestore(!!span);
      })
      .catch(e => { if (!controller.signal.aborted) fail(e.message); });
    return () => { controller.abort(); node.close(); };
  }, [ctx, sid, messageId]);

  async function confirm() {
    if (pending.current || !preview || error) return;
    pending.current = true;
    setBusy(true);
    let result;
    try {
      let draft = '';
      if (preview.native && !emptyDraft(preview.input)) {
        const state = preview.input.state.getSnapshot();
        if (state.phase !== 'plain' || state.attachmentIds.length || state.occurrences.length)
          throw Error('请先保存或清空当前草稿中的附件和引用，再撤回消息');
        draft = state.draft;
      }
      result = await rpc('tools', {
        action: 'rollback', sessionId: sid, messageId, revision: preview.revision, confirm: sid,
      });
      if (result?.childId) result.draft = draft;
    } catch (e) {
      fail(e.message);
      setBusy(false);
      return;
    }
    if (result?.childId) {
      try {
        await openReplacement(ctx, sid, result, result.draft || (restore ? preview.text : ''));
      } catch {
        fail('已撤回，请从侧栏打开新会话');
        setBusy(false);
        return;
      }
      close();
      return;
    }
    close();
    // A user can switch sessions or start editing before the host replies.
    // Keep that draft intact and never send the restored text automatically.
    try {
      const { input, span, text } = preview;
      if (restore && emptyDraft(input) && input.actions.insertText(text, span)) input.focus();
      else if (restore) input.notify('info', '已撤回，保留了当前输入框的草稿');
      if (result?.warning) input.notify('error', result.warning);
    } catch { /* the original editor was disposed */ }
  }
  return createPortal(
    <dialog ref={dialog} className="ac-rewind" aria-label="撤回消息"
      onCancel={e => { e.preventDefault(); if (!busy) close(); }}
      onClick={e => { e.stopPropagation(); if (!busy && e.target === dialog.current) close(); }}>
      <div>
        <strong>从这条消息开始撤回？</strong>
        {error ? <p role="alert">{error}</p> : !preview ? <p>正在核对会话记录…</p> : <>
          <blockquote>{preview.text || '附件消息'}</blockquote>
          {preview.logical
            ? <p>Claude Code 将从这条提问之前继续。撤回的内容仍保留在本地记录中，工作区文件保持不变。部分版本仅允许撤回最近一轮。</p>
            : preview.native
            ? <p>将在这轮提问之前继续，不带入本轮及后续内容（共 {preview.count} 轮）。原会话会保留在归档中，工作区文件保持不变。</p>
            : <p>将从原会话删除这条消息、对应回复{preview.count > 1 ? '及之后的所有内容' : ''}，共 {preview.count} 轮。此操作无法撤销，工作区文件保持不变。</p>}
          {preview.span ? <label><input type="checkbox" checked={restore} disabled={busy}
            onChange={e => setRestore(e.target.checked)} />将原文放回输入框</label>
            : preview.text && <small>输入框已有内容或暂不可编辑，将保留当前草稿。</small>}
          {preview.attachments && <small>图片和文件需重新添加。</small>}
        </>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>{error ? '关闭' : '取消'}</button>
          {!error && <button type="button" className="ac-rewind-confirm" disabled={!preview || busy}
            onClick={confirm}>{busy ? '正在撤回…' : '确认撤回'}</button>}
        </footer>
      </div>
    </dialog>, document.body,
  );
}

function RewindButton({ ctx, sid, messageId, label }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={label ? undefined : 'ac-rewind-action'} title="从这里撤回"
      aria-label="从这里撤回" onClick={e => { e.stopPropagation(); setOpen(true); }}>
      {label || <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 5 4 10l5 5M4 10h11a5 5 0 0 1 0 10h-3" />
      </svg>}
    </button>
    {open && <Confirmation key={sid + messageId} {...{ ctx, sid, messageId }} close={() => setOpen(false)} />}
  </>;
}

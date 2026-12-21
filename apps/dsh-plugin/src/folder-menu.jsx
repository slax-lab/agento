import { enabled } from './enhancements.mjs';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives';
import { flatGroup, folderPrefix } from './folders.mjs';
import { fileMenuItems } from './file-save.mjs';
import { rowOrigin } from './sidebar-view.mjs';

// DSH 0.3 resolves actions privately. Replace only the presentation of its
// copy action, keeping its localized label, shortcut handling and ordering.
// No clipboard interception and no changes to the session's routing ID.
export function registerMenus(ctx, extend, state, dialog, change) {
  const menus = ctx.contextMenus;
  const remote = id => rowOrigin(ctx.sessions.list.getSnapshot(), id)?.sessionId;
  const copy = 'agent-connect.remote-id';
  for (const target of ['session', 'sessionHeader']) {
    ctx.effect(() => menus.register({
      id: copy, target, order: target === 'session' ? 450 : 200,
      observe: () => [ctx.sessions.list, state],
      resolve: ({ sessionId }) => {
        const id = remote(sessionId);
        if (!id || !enabled(state.getSnapshot(), 'copyId')) return [];
        return [{
          id: 'copy', label: '复制远程会话 ID', icon: { key: 'workspace.copy' },
          run: async () => {
            const ok = await writeClipboard(id);
            menus.notify(ok ? '已复制远程会话 ID' : '复制失败', ok);
          },
        }];
      },
    }));
  }
  const overlay = ctx.slots.entriesOfSlot('shell.overlay').find(e => e.id === 'context-menu' || e.options?.id === 'context-menu');
  const actions = overlay?.store?.create().actions;
  if (Object.getOwnPropertyDescriptor(actions || {}, 'items')?.configurable) {
    extend(ctx, actions, 'items', original => items => {
      const target = menus.active.getSnapshot();
      if (target?.kind === 'file') return original(fileMenuItems(items, !!remote(target.value.sessionId)));
      if (target?.kind === 'workspace') {
        const id = target.value.workspaceId;
        if (id?.startsWith(folderPrefix) || id === flatGroup)
          return original(items.filter(i => !['open-in-app.workspace/reveal', 'workspace.rename/rename', 'workspace.delete/delete',
            'workspace.archiveAllSessions/archiveAllSessions'].includes(i.id)));
      }
      const substitute = items.find(i => i.id === copy + '/copy');
      if (!substitute || !items.some(i => i.id === 'session.id/copy')) return original(items);
      return original(items.filter(i => i !== substitute).map(i =>
        i.id === 'session.id/copy' ? { ...i, id: substitute.id } : i));
    });
  }
  const create = sessionId => ({ id: 'create', label: '新建文件夹', run: () => dialog.set({ action: 'create', sessionId }) });
  const folders = () => state.getSnapshot()?.folders || [];
  const run = input => () => change(input).catch(e => menus.notify(e.message));
  for (const target of ['session', 'sessionHeader']) ctx.effect(() => menus.register({
    id: 'agent-connect.folders', target, order: 150,
    observe: () => [state,ctx.workspaces.list],
    resolve: ({ sessionId }) => {
      if (!enabled(state.getSnapshot(), 'folders')) return [];
      const items = ctx.workspaces.list.getSnapshot().items;
      const current = folders().find(f => items.find(w => w.workspaceId === folderPrefix + f.id)?.sessionIds.includes(sessionId) ?? f.members.includes(sessionId));
      const children = folders().map(f => ({
        id: f.id, label: (f === current ? '✓ ' : '') + f.name, disabled: f === current,
        run: run({ action: 'move', sessionId, id: f.id }),
      }));
      if (current) children.push({ id: 'remove', label: '移出文件夹', run: run({ action: 'move', sessionId }) });
      children.push({ ...create(sessionId), separatorBefore: !!children.length });
      return [{ id: 'move', label: '移到文件夹', children }];
    },
  }));
  ctx.effect(() => menus.register({
    id: 'agent-connect.folder', target: 'workspace', order: 30,
    observe: () => [state],
    resolve: ({ workspaceId }) => {
      if (!enabled(state.getSnapshot(), 'folders')) return [];
      const folder = folders().find(f => folderPrefix + f.id === workspaceId);
      if (!folder) return [create()];
      const { id, pinned } = folder;
      return [
        { id: 'pin', label: pinned ? '取消置顶文件夹' : '置顶文件夹', icon: { key: pinned ? 'workspace.unpin' : 'workspace.pin' },
          run: run({ action: 'pin', id, pinned: !pinned }) },
        { id: 'rename', label: '重命名文件夹', icon: { key: 'workspace.rename' },
          run: () => dialog.set({ action: 'rename', folder }) },
        create(),
        { id: 'delete', label: '解散文件夹', danger: true, icon: { key: 'workspace.delete' },
          run: () => dialog.set({ action: 'delete', folder }) },
      ];
    },
  }));
}

export function FolderDialog({ store, change }) {
  const request = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return request && <Editor {...request} change={change} close={() => store.set(null)} />;
}

function Editor({ action, folder, sessionId, change, close }) {
  const ref = useRef(null);
  const [name, setName] = useState(folder?.name || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = action === 'delete';
  const title = remove ? '解散文件夹' : folder ? '重命名文件夹' : '新建文件夹';
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    dialog.querySelector('input')?.select();
    return () => dialog.close();
  }, []);
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await change({ action, id: folder?.id, name, sessionId });
      close();
    } catch (e) { setBusy(false); setError(e.message); }
  }
  return createPortal(
    <dialog className="ac-rewind" ref={ref} aria-label={title} onCancel={e => busy ? e.preventDefault() : close()}
      onClick={e => { e.stopPropagation(); if (!busy && e.target === ref.current) close(); }}>
      <div>
        <strong>{title}</strong>
        <form className="ac-folder-form" onSubmit={submit}>
          {remove ? <p>「{name}」中的会话将回到原来的分组，所有对话和置顶状态都会保留。</p> :
            <input aria-label="文件夹名称" placeholder="文件夹名称" maxLength={64} value={name}
              onChange={e => setName(e.target.value)} disabled={busy} />}
          {error && <p role="alert" className="ac-alert">{error}</p>}
          <footer>
            <button type="button" disabled={busy} onClick={close}>取消</button>
            <button type="submit" className={remove ? 'ac-rewind-confirm' : 'ac-folder-save'} disabled={busy || !name.trim()}>
              {remove ? '解散' : folder ? '保存' : sessionId ? '创建并移入' : '创建'}
            </button>
          </footer>
        </form>
      </div>
    </dialog>, document.body);
}

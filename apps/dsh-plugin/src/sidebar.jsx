import { ForkDialog, forkChooser } from './fork-dialog.jsx';
import { enabled, featureScope } from './enhancements.mjs';
import { FolderDialog, registerMenus } from './folder-menu.jsx';
import { flatGroup, folderPrefix } from './folders.mjs';
import { nativeCLIIDs } from '@agento/core/local-launch';
import { folderSignals } from './folder-status.mjs';
import { attentionOf } from './agent-activity.mjs';
import { pendingLabel } from './agent-activity.jsx';
import { trackFork } from './fork-progress.mjs';
import React, { useMemo, useSyncExternalStore } from 'react';
import { RemoveDevice } from './device-removal.jsx';
import { groupMarks, removableDevices, rowOrigin, showRowMarks, views } from './sidebar-view.mjs';
import { brandIcon } from './brand.mjs';
import { SidebarMenu } from './sidebar-menu.jsx';

function OfflineMark({ sessionId, useSessions, useSessionStatus, useShowRowMarks }) {
  const visible = useShowRowMarks(value => value === true || value.has(sessionId));
  const attention = useSessions(list => sessionId.startsWith('agent-connect-') && attentionOf(list, sessionId));
  const nativePending = useSessionStatus(status => !!status.get(sessionId)?.pendingInteraction);
  if (attention && !nativePending) return <span className="ac-pending">{pendingLabel(attention)}</span>;
  if (!visible || !sessionId.startsWith('agent-connect-')) return null;
  return <SessionOffline sessionId={sessionId} useSessions={useSessions} />;
}

function SessionOffline({ sessionId, useSessions }) {
  const offline = useSessions(list => rowOrigin(list, sessionId)?.online === false);
  return offline ? <span className="ac-row-offline" title="设备离线，显示缓存对话">离线</span> : null;
}

function AgentMark({ sessionId, useSessions, useShowRowMarks }) {
  const visible = useShowRowMarks(value => value === true || value.has(sessionId));
  if (!visible || !sessionId.startsWith('agent-connect-')) return null;
  return <SessionMark sessionId={sessionId} useSessions={useSessions} />;
}

// Contribute one line to DSH's own hover card. The list projection is
// already available offline and reading it never opens a conversation.
function SessionOrigin({ sessionId, useSessions }) {
  const origin = useSessions(list => rowOrigin(list, sessionId));
  if (!origin) return null;
  return <div className="ac-hover-origin"><bdi>{origin.device}</bdi> · <bdi>{origin.agent}</bdi></div>;
}

function SessionMark({ sessionId, useSessions }) {
  const origin = useSessions(list => rowOrigin(list, sessionId));
  const src = origin && brandIcon(origin.sourceProvider || origin.provider);
  if (!src) return null;
  return <img data-ac-agent-mark="" src={src} alt={origin.agent} draggable={false} width={16} height={16} />;
}

// The native group heading has no icon slot. Decorate only our own virtual
// folders, leaving the native hover chevron, drag target and actions intact.
function GroupMarks({ useSessions, useWorkspaces }) {
  const items = useWorkspaces(s => s.items);
  const marks = useSessions(s => JSON.stringify(groupMarks(items, s)));
  const rules = useMemo(() => JSON.parse(marks).map(([id, provider]) => {
    const icon = brandIcon(provider);
    if (!icon) return '';
    const folder = '[data-row-key="workspace:' + CSS.escape(id) + '"] > span:first-child:has(> svg)';
    // The two desktop app marks include transparent macOS icon padding.
    const size = ['codex', 'codex-local', 'kimi', 'kimi-local'].includes(provider) ? '20px' : '16px';
    return folder + '{background:url("' + icon + '") center/' + size + ' no-repeat}' +
      folder + ' > svg{visibility:hidden}';
  }).join('\n'), [marks]);
  return <style>{rules}</style>;
}

const signals = [
  ['done', '已完成', 'var(--dsw-alias-state-success-primary, #22c55e)'],
  ['pending', '待操作', 'var(--dsw-alias-state-warn-primary, #eab308)'],
  ['failed', '执行失败', 'var(--dsw-alias-state-error-primary, #ef4444)'],
];

// DSH has no workspace title slot. Keep its label, drag handle and pin intact
// and add one non-interactive strip inside the title column.
function FolderMarks({ items, useWorkspaces, useSessions, useSessionStatus }) {
  const archivedIds = useWorkspaces(s => s.archivedSessionIds);
  const archived = useMemo(() => new Set(archivedIds), [archivedIds]);
  const list = useSessions(s => s);
  const rules = useSessionStatus(statuses => items.map(({ workspaceId, sessionIds }) => {
    const flags = folderSignals(sessionIds, list, statuses, archived);
    const dots = signals.filter(([key]) => flags[key]);
    if (!dots.length) return '';
    const label = dots.map(([, text]) => text).join('、');
    const background = dots.map(([, , color], i) =>
      'radial-gradient(circle, ' + color + ' 2.6px, transparent 3.2px) ' + i * 10 + 'px center / 6px 6px no-repeat');
    const row = '[data-row-key="workspace:' + CSS.escape(workspaceId) + '"]';
    return row + '{--ac-folder-seat:""}' + row + ' > span:nth-child(3)::after{' +
      'content:"" / "' + label + '";width:' + (dots.length * 10 - 4) + 'px;background:' + background.join(',') + '}';
  }).join(''));
  return rules ? <style>{rules}</style> : null;
}

function FolderIndicators(props) {
  const items = props.useWorkspaces(s => s.items);
  const folders = useMemo(() => items.filter(w => w.workspaceId.startsWith(folderPrefix) && w.sessionIds.length), [items]);
  return folders.length ? <FolderMarks {...props} items={folders} /> : null;
}

function RemovalDialog({ store }) {
  const device = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return device ? <RemoveDevice device={device} close={() => store.set(null)} /> : null;
}

function ForkNotice({ store }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  if (!state) return null;
  return <div className="ac-fork-notice" role={state.error ? 'alert' : 'status'}>
    {!state.error && !state.done && <span aria-hidden="true" className="ac-fork-spin" />}
    <span>{state.message}</span>
    {state.error && <button aria-label="关闭分叉提示" onClick={() => store.set(null)}>×</button>}
  </div>;
}

// DSH owns the list, focus, ordering, status and row actions.
export function registerSidebar(ctx, extend, rpc, storeFactory, state) {
  const nativeView = () => ctx.slots.entriesOfSlot('sidebar.workspaces').find(e => e.store)?.store?.create();
  const visible = storeFactory(new Set());
  const rowHooks = () => ({ hooks: { showRowMarks: visible } });
  const hover = 'sidebar.session.row.hover';
  featureScope(ctx, state, 'origin', scope => {
    scope.slots.inject(hover, () => scope.slots.register({
      name: hover, id: 'agent-connect.origin', order: 5,
    }, SessionOrigin));
  });
  const trailing = 'sidebar.session.row.trailing';
  ctx.slots.inject(trailing, () => ctx.slots.register({
    name: trailing, id: 'agent-connect.offline', order: 20, inject: rowHooks,
  }, OfflineMark));
  // Only the idle leading seat. DSH replaces it with its own status when
  // needed. Share one layout subscription across all visible rows.
  const name = 'sidebar.session.row.leading';
  ctx.slots.inject(name, function* () {
    const view = nativeView();
    const list = ctx.workspaces.list;
    let filter, lastItems, lastLayout;
    const refreshArchives = () => {
      if (filter === 'show' || filter === 'only') void rpc('tools', { action: 'archives' }).catch(() => {});
    };
    function update() {
      const current = view?.getSnapshot().archivedFilter;
      if (filter !== current) {
        filter = current;
        refreshArchives();
      }
      const items = list.getSnapshot().items;
      const layout = view?.getSnapshot().groupBy;
      if (items === lastItems && layout === lastLayout) return;
      lastItems = items;
      lastLayout = layout;
      const next = showRowMarks(layout, items) ||
        new Set(items.filter(w => w.workspaceId.startsWith(folderPrefix)).flatMap(w => w.sessionIds));
      const last = visible.getSnapshot();
      if (last !== next && (last === true || next === true || last.size !== next.size || [...next].some(id => !last.has(id))))
        visible.set(next);
    }
    update();
    yield ctx.on('connection/reset', refreshArchives);
    if (view) yield view.subscribe(update);
    yield list.subscribe(update);

  });
  featureScope(ctx, state, 'icons', scope => {
    scope.slots.inject(name, () => scope.slots.register({
      name, id: 'agent-connect.mark', order: 20, inject: rowHooks,
    }, AgentMark));
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'agent-connect.group-marks',
    }, GroupMarks));
  });
  const removal = storeFactory(null);
  for (const target of ['session', 'workspace']) ctx.effect(() => ctx.contextMenus.register({
    id: 'agent-connect.remove-device.' + target, target, order: 280,
    observe: () => [ctx.sessions.list, ctx.workspaces.list],
    resolve: item => {
      const devices = removableDevices(item, ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot().items);
      return devices.map((device, index) => ({
        id: 'remove-device-' + index,
        label: (device.provider === 'relay' ? '断开整台配对电脑' : '从列表移除设备') + (devices.length > 1 ? ' · ' + device.agent + ' · ' + device.name : ''),
        danger: true, icon: { key: 'workspace.delete' },
        run: () => removal.set(device),
      }));
    },
  }));
  const notice = storeFactory(null);
  const chooser = forkChooser(storeFactory(null), ctx.sessions);
  state.chooseFork = chooser.choose;
  ctx.effect(() => () => chooser.close());
  let hide;
  function publish(value) {
    if ((value.done || value.error) && notice.getSnapshot()?.key !== value.key) return;
    clearTimeout(hide);
    notice.set(value);
    if (value.done || value.error) hide = setTimeout(() => notice.set(null), value.error ? 10000 : 1800);
  }
  ctx.effect(() => () => clearTimeout(hide));
  if (ctx.sessions.fork) extend(ctx, ctx.sessions, 'fork',
    original => trackFork(request => {
      // The local CLI can create a child but has no independent rename command.
      const provider = rowOrigin(ctx.sessions.list.getSnapshot(), request.sessionId)?.provider;
      return original(nativeCLIIDs.includes(provider) ? { ...request, increaseTitle: false } : request);
    }, child => ctx.uiWorkspace.openSession(child), publish, chooser.choose));

  let revision = 0;
  let pending = Promise.resolve();
  async function select(mode, activate = true, signal, edit) {
    const current = ++revision;
    // Apply rapid choices in order: the host persists them and broadcasts
    // workspace changes independently of the response to this client.
    const request = pending.then(() => rpc('sidebarView', edit || (mode ? { mode } : {}), signal));
    pending = request.catch(() => {});
    const view = await request;
    if (signal?.aborted || current !== revision) return;
    const previous = state.getSnapshot();
    state.set(view);
    if (previous && enabled(previous,'hideDelegated') !== enabled(view,'hideDelegated'))
      await ctx.sessions.refresh?.();
    const layout = nativeView();
    if (!layout) return;
    const { actions } = layout;
    if (edit?.action === 'create' || edit?.id && edit?.action === 'move') {
      const id = edit.id || view.folders.at(-1).id;
      actions.setGroupExpanded(folderPrefix + id, true);
    }
    if (view.folders?.length && layout.getSnapshot().groupBy === 'flat' && !mode)
      return select('flat');
    if (view.mode === 'flat') {
      if (!view.folders?.length) actions.setGroupBy('flat');
      else {
        actions.setGroupBy('workspace');
        if (previous?.mode !== 'flat' || !previous.folders?.length) actions.setGroupExpanded(flatGroup, true);
      }
    } else if (mode && activate) actions.setGroupBy('workspace');
  }
  const refresh = () => void select().catch(() => {});
  // Apply agent changes when the native turn ends, even without a window focus change.
  ctx.remote.$on('api-session/status', (id, running) => {
    if (!running && !id.startsWith('agent-connect-')) refresh();
  });
  const selectFromMenu = mode => select(mode, false).catch(refresh);
  const dialog = storeFactory(null);
  const change = edit => select(undefined, false, undefined, edit);
  // The workspace feed updates every window. Refresh menu membership and
  // pin state when returning from another window without polling the host.
  ctx.effect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  });
  state.save = change;
  state.refresh = refresh;
  registerMenus(ctx, extend, state, dialog, change);
  refresh();

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'agent-connect.sidebar',
  }, props => <>
    <ForkNotice store={notice} />
    <ForkDialog store={chooser.store} workspace={ctx.uiWorkspace} />
    <RemovalDialog store={removal} />

    <FolderIndicators {...props} />
    <FolderDialog store={dialog} change={change} />
    <SidebarMenu state={state} select={selectFromMenu} create={() => dialog.set({ action: 'create' })} />
  </>));
  ctx.effect(() => ctx.contextMenus.register({
    id: 'agent-connect.sidebar-view',
    target: 'workspace',
    order: 40,
    observe: () => [state],
    resolve: () => !enabled(state.getSnapshot(), 'grouping') ? [] : [{
      id: 'view',
      label: '会话分区',
      children: views.map(({ mode, label }) => ({
        id: mode,
        label: (nativeView()?.getSnapshot().groupBy === 'workspace' && state.getSnapshot()?.mode === mode ? '✓ ' : '') + label,
        run: () => select(mode),
      })),
    }],
  }));
  return signal => select(undefined, false, signal);
}

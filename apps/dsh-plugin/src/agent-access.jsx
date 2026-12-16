import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import * as UI from '@deepseek-ai/dsh-client-ui-primitives';
import { rpc } from './requests.jsx';

function glyph(id, trigger = false) {
  const icons = {
    'read-only': [UI.PermissionIconReadOnlyRegular, UI.PermissionIconReadOnlyMedium],
    'workspace-write': [UI.PermissionIconWorkspaceWriteRegular, UI.PermissionIconWorkspaceWriteMedium],
    'full-access': [UI.PermissionIconFullAccessRegular, UI.PermissionIconFullAccessMedium],
  };
  const Icon = icons[id]?.[trigger ? 1 : 0];
  return Icon && <Icon />;
}

function ConfirmAccess({ option, close, accept }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog ref={ref} className="ac-rewind" aria-label="确认切换权限" onCancel={close}
      onClick={event => { event.stopPropagation(); if (event.target === ref.current) close(); }}>
      <div>
        <strong>为当前对话启用{option.name}？</strong>
        <p>{option.detail}。此选择会保存在当前项目的这条对话里。</p>
        <footer>
          <button type="button" onClick={close}>取消</button>
          <button type="button" className="ac-rewind-confirm" onClick={accept}>启用{option.name}</button>
        </footer>
      </div>
    </dialog>, document.body);
}

// Use the host's composer menu and glyphs, but never change DSH's own sandbox.
function AccessMenu({ provider, deviceId, cwd, permissions = [], permission, disabled, select, dispatch }) {
  const [open, show] = useState(false);
  const [confirm, ask] = useState(null);
  const [busy, save] = useState(false);
  const [profiles, setProfiles] = useState();
  const codex = provider === 'codex' || provider === 'codex-local';
  useEffect(() => {
    if (!open || !codex) return;
    const controller = new AbortController();
    rpc('tools', { action: 'permissionOptions', deviceId, cwd: cwd || '' }, controller.signal)
      .then(options => { if (!controller.signal.aborted) setProfiles({ options }); },
        error => { if (!controller.signal.aborted) setProfiles({ error: error.message }); });
    return () => controller.abort();
  }, [open, codex, deviceId, cwd]);
  if (!permissions.length && !dispatch) return null;
  const current = permissions.find(p => p.id === permission);
  const options = codex ? profiles?.options ?? [] : permissions;
  const items = options.map(p => ({ id: p.id, label: p.name, icon: glyph(p.id) }));
  if (!items.length && codex) items.push({ id: 'loading', disabled: true,
    label: profiles?.error || (profiles ? '项目没有可切换的权限' : '正在读取项目权限…') });
  if (dispatch) {
    if (items.length) items.push({ id: 'sep', type: 'separator' });
    items.push({ id: 'dispatch', label: dispatch.label });
  }
  async function apply(id) {
    ask(null);
    save(true);
    try { await select(id); } finally { save(false); }
  }
  function choose(id) {
    show(false);
    if (id === 'dispatch') return dispatch?.toggle();
    const option = options.find(p => p.id === id);
    if (!option || disabled || busy) return;
    if (id === 'full-access' || id === 'bypassPermissions' || ((provider === 'kimi' || provider === 'kimi-local') && id === 'auto')) ask(option);
    else void apply(id);
  }
  const label = current?.name || (permissions.length ? '默认权限' : '协作工具');
  return <>
    <UI.Menu portal align="start" side="top" open={open} onClose={() => show(false)}
      selectedId={current?.id} items={items} onSelect={choose}
      anchor={<button className="ac-seat ac-access" type="button" aria-label={'Agent 权限，' + label} aria-haspopup="menu"
        title={(current?.detail || '沿用 Agent 设置') + '。切换从下一轮发送生效'}
        aria-expanded={open} disabled={disabled || busy || !!confirm}
        onClick={() => { if (!open) setProfiles(undefined); show(!open); }}>
        {glyph(current?.id, true)}
        <span>{label}</span>
        <UI.IconChevronDownOutlineRegular size={12} />
      </button>} />
    {confirm && <ConfirmAccess option={confirm} close={() => ask(null)} accept={() => void apply(confirm.id)} />}
  </>;
}

export function AgentAccess({ draft, chat }) {
  const state = draft || chat.access;
  const value = useSyncExternalStore(state.subscribe, draft ? draft.get : state.getSnapshot);
  if (!draft) return value && <AccessMenu key={JSON.stringify([value.deviceId, value.cwd, value.disabled])} {...value} select={chat.selectPermission} />;
  if (!value.deviceId) return null;
  const { choices, local, agent } = draft.catalog || {};
  const dispatch = choices?.dispatch && (local || agent === 'Codex') && {
    label: (value.dispatch ? '✓ ' : '') + (local ? 'MCP 调度' : '远程协作工具（实验）'),
    toggle: () => draft.select({ ...draft.get(), dispatch: !value.dispatch }),
  };
  return <AccessMenu key={JSON.stringify([value.deviceId, value.cwd, value.sending])}
    deviceId={value.deviceId} cwd={value.cwd} provider={draft.device?.provider}
    permissions={choices?.permissions} permission={value.permission ?? choices?.defaults?.permission}
    disabled={value.sending} dispatch={dispatch}
    select={permission => draft.select({ ...draft.get(), permission })} />;
}

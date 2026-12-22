import { agentProfile } from '@agento/core/agent-profiles';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import * as UI from '@deepseek-ai/dsh-client-ui-primitives';
import { usesNativeCLI } from '@agento/core/local-launch';
import { goalModes } from './draft-client.mjs';
import { rpc } from './requests.jsx';

function glyph(id, trigger = false) {
  const icons = {
    'read-only': [UI.PermissionIconReadOnlyRegular, UI.PermissionIconReadOnlyMedium],
    'workspace-write': [UI.PermissionIconWorkspaceWriteRegular, UI.PermissionIconWorkspaceWriteMedium],
    'full-access': [UI.PermissionIconFullAccessRegular, UI.PermissionIconFullAccessMedium],
  };
  const Icon = icons[id === 'danger-full-access' ? 'full-access' : id]?.[trigger ? 1 : 0];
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
function AccessMenu({ provider, deviceId, cwd, permissions = [], permission, disabled, needsProject, select }) {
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
  if (!permissions.length) return null;
  const current = permissions.find(p => p.id === permission);
  const options = codex ? profiles?.options ?? [] : permissions;
  const items = options.map(p => ({ id: p.id, label: p.name, icon: glyph(p.id) }));
  if (!items.length && codex) items.push({ id: 'loading', disabled: true,
    label: profiles?.error || (profiles ? '项目没有可切换的权限' : '正在读取项目权限…') });
  async function apply(id) {
    ask(null);
    save(true);
    try { await select(id); } finally { save(false); }
  }
  function choose(id) {
    show(false);
    const option = options.find(p => p.id === id);
    if (!option || disabled || busy) return;
    if (id === 'danger-full-access' || id === 'full-access' || id === 'bypassPermissions' ||
        (provider === 'hermes-local' && ['dont_ask', 'session'].includes(id)) ||
        ((provider === 'kimi' || provider === 'kimi-local') && id === 'auto')) ask(option);
    else void apply(id);
  }
  const label = needsProject ? '先选项目' : current?.name || '默认权限';
  return <>
    <UI.Menu portal align="start" side="top" open={open} onClose={() => show(false)}
      selectedId={current?.id} items={items} onSelect={choose}
      anchor={<button className="ac-seat ac-access" type="button" aria-label={'Agent 权限，' + label} aria-haspopup="menu"
        title={needsProject ? '请先选择本机项目，再设置权限' : (current?.detail || '沿用 Agent 设置') + '。切换从下一轮发送生效'}
        aria-expanded={open} disabled={disabled || needsProject || busy || !!confirm}
        onClick={() => { if (!open) setProfiles(undefined); show(!open); }}>
        {glyph(current?.id, true)}
        <span>{label}</span>
        <UI.IconChevronDownOutlineRegular size={12} />
      </button>} />
    {confirm && <ConfirmAccess option={confirm} close={() => ask(null)} accept={() => void apply(confirm.id)} />}
  </>;
}

function GoalToggle({target, deviceId, disabled, ctx, binding}) {
  const [on, set] = useState(() => goalModes.get(target)?.deviceId === deviceId);
  useEffect(() => () => { goalModes.delete(target); }, [target]);
  return <button type="button" className="ac-seat ac-goal-toggle" disabled={disabled} aria-pressed={on}
    title={on ? '退出持续目标模式' : '将输入内容作为持续目标发送，也可输入 /goal 目标'}
    onClick={() => {
      if (on) goalModes.delete(target);
      else goalModes.set(target, {deviceId, clear: () => set(false)});
      set(!on);
      const session = binding || ctx.sessions.binding?.(target.id);
      if (session) ctx.conversation.input.for(session.ctx).focus();
    }}>
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <circle cx="8" cy="8" r="6.5"/><circle cx="8" cy="8" r="3.5"/><circle cx="8" cy="8" r="1" fill="currentColor"/>
    </svg>{on ? '持续目标' : '目标'}
  </button>;
}
export function AgentAccess({ draft, chat, ctx, binding }) {
  const state = draft || chat.access;
  const value = useSyncExternalStore(state.subscribe, draft ? draft.get : state.getSnapshot);
  const provider = draft?.device?.sourceProvider || draft?.device?.provider || value?.provider;
  const toggle = value?.deviceId && (draft?.catalog?.choices?.goal ?? value.goal ?? agentProfile(draft?.device || value).goal) &&
    <GoalToggle key={value.deviceId} target={draft || binding} deviceId={value.deviceId}
      disabled={value.sending || value.disabled} ctx={ctx} binding={binding} />;
  const [requesting, setRequesting] = useState(false);
  if (!draft) return value && <>{toggle}
    {value.compact && <button type="button" className="ac-seat" title="压缩当前对话的上下文 · /compact"
      disabled={value.disabled || requesting || value.compacting}
      onClick={async () => {
        setRequesting(true);
        try { await chat.compact(); } finally { setRequesting(false); }
      }}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M2 8h12M8 1v4m-3-3 3 3 3-3M8 15v-4m-3 3 3-3 3 3"/>
      </svg>{value.compacting ? '压缩中' : requesting ? '请求中' : '压缩'}
    </button>}
    <AccessMenu key={JSON.stringify([value.deviceId, value.cwd, value.disabled])} {...value} select={chat.selectPermission} /></>;
  if (!value.deviceId) return null;
  const { choices } = draft.catalog || {};
  return <>{toggle}<AccessMenu key={JSON.stringify([value.deviceId, value.cwd, value.sending])}
    deviceId={value.deviceId} cwd={value.cwd} provider={provider}
    permissions={choices?.permissions} permission={value.permission ?? choices?.defaults?.permission}
    disabled={value.sending} needsProject={usesNativeCLI(provider) && !value.cwd?.trim().startsWith('/')}
    select={permission => draft.select({ ...draft.get(), permission })} /></>;
}

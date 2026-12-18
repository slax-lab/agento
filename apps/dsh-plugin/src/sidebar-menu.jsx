import { enabled } from './enhancements.mjs';
import React, { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  IconAgentPresetOutlineRegular,
  IconGlobeOutlineRegular,
  IconFolderCloseRegular,
  MenuItemButton,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { folderPrefix } from './folders.mjs';
import { sidebarMode, views } from './sidebar-view.mjs';

// DSH 0.2/0.3 has no registration point for ViewOptionsMenu. Its anchored
// portal contains three layout buttons before the first separator. Only add
// items to that exact menu. A changed layout falls back to the context menu.
function groupingMenu(anchor) {
  const popup = [...document.querySelectorAll('body > [role="menu"]')]
    .find(menu => menu.style.positionAnchor === anchor);
  const viewport = popup?.querySelector(':scope > [role="presentation"]');
  if (!viewport) return;
  const rows = [];
  for (const child of viewport.children) {
    if (child.getAttribute('role') === 'separator') break;
    if (child.querySelector('button[role="menuitem"]')) rows.push(child);
  }
  if (rows.length !== 3) return;
  const [workspace, tree, flat] = rows;
  const checked = rows.findIndex(row => row.querySelector('button > svg:last-child'));
  if (checked < 0) return;
  return { popup, workspace, tree, flat, layout: ['workspace', 'workspace-tree', 'flat'][checked] };
}

export function SidebarMenu({ state, select, create }) {
  const [menu, setMenu] = useState(null);
  const view = useSyncExternalStore(state.subscribe, state.getSnapshot);
  const active = sidebarMode(menu?.layout, view?.mode);
  useLayoutEffect(() => {
    let frame, cleanup;
    const clear = () => {
      cancelAnimationFrame(frame);
      cleanup?.();
      cleanup = undefined;
    };
    function open(event) {
      const button = event.target.closest?.('[data-sidebar-workspace-header] button');
      const anchor = button?.closest('[style*="anchor-name"]')?.style.anchorName;
      if (!anchor) return;
      clear();
      setMenu(null);
      frame = requestAnimationFrame(() => {
        const group = groupingMenu(anchor);
        if (!group) return;
        const { popup, workspace, tree, flat } = group;
        const mount = document.createElement('div');
        mount.style.display = 'contents';
        flat.before(mount);
        // A native selection must restore actual project membership, even
        // when DSH already considers the underlying layout "workspace".
        let mode = 'projects';
        const activate = () => void select(mode);
        const flatten = event => {
          if (!state.getSnapshot()?.folders?.length) return;
          event.preventDefault();
          event.stopPropagation();
          mode = 'flat';
          workspace.querySelector('button[role="menuitem"]').click();
        };
        flat.addEventListener('click', flatten, true);
        workspace.addEventListener('click', activate, true);
        tree.addEventListener('click', activate, true);
        const observer = new MutationObserver(() => {
          if (popup.isConnected) return;
          clear();
          setMenu(null);
        });
        observer.observe(popup.parentElement, { childList: true });
        cleanup = () => {
          observer.disconnect();
          flat.removeEventListener('click', flatten, true);
          workspace.removeEventListener('click', activate, true);
          tree.removeEventListener('click', activate, true);
          mount.remove();
        };
        setMenu({ ...group, mount, pick(next) {
          // Let DSH apply its layout, close the menu and restore focus.
          mode = next;
          workspace.querySelector('button[role="menuitem"]').click();
        } });
      });
    }
    document.addEventListener('click', open, true);
    return () => {
      clear();
      document.removeEventListener('click', open, true);
    };
  }, [select, state]);

  useLayoutEffect(() => {
    if (!menu || !active || active === 'projects') return;
    const check = menu.workspace.querySelector('button > svg:last-child');
    if (!check) return;
    const previous = check.style.display;
    check.style.display = 'none';
    const clone = active === 'flat' && check.cloneNode(true);
    if (clone) {
      clone.style.display = previous;
      menu.flat.querySelector('button').append(clone);
    }
    return () => { check.style.display = previous; if (clone) clone.remove(); };
  }, [menu, active]);

  const pins = view?.folders?.filter(f => f.pinned).map(f =>
    '[data-row-key="workspace:' + CSS.escape(folderPrefix + f.id) + '"]{--ac-folder-seat:"";--ac-folder-pin:var(--dsw-alias-label-caption)}').join('');
  const choices = menu && <>
    {enabled(view, 'grouping') && views.filter(v => v.mode !== 'projects').map(({ mode, label }) => (
      <MenuItemButton
        key={mode}
        icon={mode === 'agents' ? <IconAgentPresetOutlineRegular /> : <IconGlobeOutlineRegular />}
        current={active === mode}
        selected={active === mode}
        onSelect={() => menu.pick(mode)}
      >
        {label}
      </MenuItemButton>
    ))}
    {enabled(view, 'folders') && <MenuItemButton icon={<IconFolderCloseRegular />} onSelect={() => {
      menu.popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      create();
    }}>新建文件夹</MenuItemButton>}
  </>;
  return <>
    {pins && <style>{pins}</style>}
    {menu && createPortal(choices, menu.mount)}
  </>;
}

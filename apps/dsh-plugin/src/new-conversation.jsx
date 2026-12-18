import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Input, Menu, IconChevronDownOutlineRegular, IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { isACP } from '@agento/core/local-launch';
import { rpc } from './requests.jsx';
import { ProjectPicker } from './project-picker.jsx';
import { brandIcon, shortDevice } from './brand.mjs';

const canBrowse = d => d && !d.local && ['codex', 'kimi'].includes(d.provider);
const leaf = (path) => path?.split('/').filter(Boolean).at(-1) || path;
const Mark = ({ provider, size = 16 }) => (
  <img className="ac-seat-mark" src={brandIcon(provider)} alt="" width={size} height={size} aria-hidden="true" />
);
const menuLabel = (name, detail) => (
  <span className="ac-menu-label">
    <span>{name}</span>
    {detail && <span className="ac-item-secondary">{detail}</span>}
  </span>
);
const tilde = (path) => String(path || '').replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
const parent = (path) => String(path || '').replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
const isPath = (text) => /^(\/|~\/)/.test(text.trim());
const Glyph = ({ d }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const SEARCH = 'M7 12.5a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11ZM14.5 14.5l-3.6-3.6';
const CHECK = 'M3 8.5l3.2 3L13 4.5';

// Projects of the chosen Agent, newest first. The query matches project names
// and paths only; an absolute path offers itself as a project.
function projectRows(device, query) {
  const q = query.trim().toLowerCase();
  const rows = device.projects
    .filter((cwd) => !q || leaf(cwd).toLowerCase().includes(q) || cwd.toLowerCase().includes(q))
    .map((cwd) => ({ key: cwd, choice: { cwd }, title: leaf(cwd), detail: tilde(parent(cwd)) }));
  if (device.provider === 'cursor') {
    const repo = query.trim().replace(/^https:\/\/github.com\//i, '').replace(/^\//,'');
    if (/^[\w-]+\/[\w.-]+$/.test(repo) && !device.projects.includes('/' + repo))
      rows.unshift({ key: 'repo', choice: { cwd: '/' + repo }, title: repo, detail: 'GitHub' });
    return rows;
  }
  if (isPath(query)) rows.unshift({ key: 'path', choice: { cwd: query.trim(), browse: canBrowse(device) },
    title: (canBrowse(device) ? '前往 ' : '使用 ') + query.trim(), detail: device.label });
  else rows.push({ key: 'manual', choice: { cwd: '', manual: true },
    title: canBrowse(device) ? '浏览远程目录…' : device.local ? '选择文件夹…' : '其他路径…', quiet: true });
  return rows;
}

function ProjectPopover({ anchor, device, selection, onPick, onClose, toggle }) {
  const native = device.provider === 'dsh';
  const [adding, setAdding] = useState(native);
  const dirs = selection.additionalDirs || [];
  const multi = !!selection.cwd && !selection.manual && device.multiProject;
  function select(choice) {
    if (adding && !choice.manual && !choice.browse) return toggle(choice.cwd);
    return onPick(choice, adding);
  }
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState(null);
  const panel = useRef(null),
    input = useRef(null);
  const [extra, setExtra] = useState([]);
  const [hint, setHint] = useState(['cursor', 'opencode-web'].includes(device.provider) ? '正在加载项目…' : '');
  useEffect(() => {
    if (!['cursor', 'opencode-web'].includes(device.provider)) return;
    const controller = new AbortController();
    rpc('targets', { action: 'cloudProjects', deviceId: device.id }, controller.signal).then(paths => {
      if (controller.signal.aborted) return;
      setExtra(paths);
      setHint(!paths.length && device.provider === 'cursor' ? '输入 owner/repo 选择仓库' : '');
    }, e => { if (!controller.signal.aborted) setHint(e.message); });
    return () => controller.abort();
  }, [device.id, device.provider]);
  const rows = projectRows({ ...device, projects: [...new Set([...device.projects, ...extra])] }, query);
  useLayoutEffect(() => {
    const measure = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(360, window.innerWidth - 16),
        left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
      const below = window.innerHeight - r.bottom - 16,
        above = r.top - 16,
        down = below >= 280 || below >= above;
      const maxHeight = Math.min(420, Math.max(180, down ? below : above), window.innerHeight - 16);
      setPlace({ left, width, maxHeight, ...(down ? { top: r.bottom + 6 } : { bottom: window.innerHeight - r.top + 6 }) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [anchor]);
  useEffect(() => {
    input.current?.focus();
    const away = (e) => {
      if (!panel.current?.contains(e.target) && !anchor.current?.contains(e.target)) onClose();
    };
    const esc = (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor.current?.focus();
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', esc, true);
    };
  }, [anchor, onClose]);
  useEffect(() => {
    panel.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rows.length;
      if (n) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const row = rows[Math.min(active, rows.length - 1)];
      if (row) select(row.choice);
    }
  };
  return (
    <div ref={panel} className="ac-popover" role="dialog" aria-label="选择项目" style={place || { visibility: 'hidden' }}>
      <label className="ac-search">
        <Glyph d={SEARCH} />
        <input
          ref={input}
          value={query}
          placeholder={device.provider === 'cursor' ? '搜索或输入 GitHub owner/repo' : '搜索 ' + device.agent + ' 的项目，或粘贴路径'}
          aria-label="搜索项目"
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={onKeyDown}
        />
      </label>
      {multi && <div className="ac-project-roots">
        <div className="ac-root-head">
          <span title={selection.cwd}>主目录 · {leaf(selection.cwd)}</span>
          <button type="button" className="ac-seat" aria-pressed={adding} onClick={() => native ? onClose() : setAdding(!adding)}>
            {adding ? '完成添加' : '＋ 添加项目'}
          </button>
        </div>
        {!!dirs.length && <div className="ac-extra-list">
        {dirs.map(path => <button key={path} type="button" title={path} className="ac-seat" aria-label={'移除 '+leaf(path)} onClick={() => toggle(path)}>
          <span>{leaf(path)} · {tilde(parent(path))}</span> ×
        </button>)}
        </div>}
      </div>}
      {hint && <small className="ac-muted" role="status">{hint}</small>}
      <div className="ac-options" role="listbox" aria-label="项目">
        {rows.map((row, i) => {
          if (row.quiet) return null;
          const picked = !row.choice.manual && !selection.manual && (row.choice.cwd === selection.cwd || dirs.includes(row.choice.cwd));
          return (
            <div
              key={row.key}
              className={'ac-opt' + (row.quiet ? ' ac-opt-quiet' : '')}
              role="option"
              aria-selected={picked}
              data-active={i === active ? '' : undefined}
              onPointerMove={() => i !== active && setActive(i)}
              onClick={() => select(row.choice)}
            >
              {row.quiet && <IconFolderCloseRegular size={15} aria-hidden="true" />}
              <span className="ac-opt-text">
                <span className="ac-opt-title">{row.title}</span>
                {row.detail && <span className="ac-opt-detail">{row.detail}</span>}
              </span>
              {picked && (
                <span className="ac-opt-check">
                  <Glyph d={CHECK} />
                </span>
              )}
            </div>
          );
        })}
        {!hint && !rows.length && <div className="ac-opt-empty">{device.provider === 'cursor' ? '请输入 GitHub owner/repo' : '没有匹配的项目，可以粘贴绝对路径'}</div>}
      </div>
      {rows.at(-1)?.quiet && <button type="button" className="ac-browse-foot" data-active={active === rows.length-1 ? '' : undefined}
        onClick={()=>select(rows.at(-1).choice)}><IconFolderCloseRegular size={15}/>{rows.at(-1).title}</button>}
    </div>
  );
}

// The hero row's workspace chip, Agent preset, branch and worktree options only
// apply to DSH itself. While a remote Agent is the destination they are hidden,
// so the row shows one destination: Agent, device and project.
function useHeroRow(root, remote) {
  useLayoutEffect(() => {
    // The row starts with DSH's workspace chip; the outermost such ancestor is
    // the hero row (the options strip can itself start with a menu button).
    let node = root.current,
      row;
    const path = [];
    for (let i = 0; node && i < 4; i++) {
      const parent = node.parentElement,
        first = parent?.firstElementChild;
      path.push(node);
      if (first !== node && first?.matches('button[aria-haspopup="menu"]') && !first.contains(root.current))
        row = parent;
      node = parent;
    }
    if (!row) return;
    // Every element between the row and this seat is marked; their other
    // children (chip, preset, branch, worktree) hide while remote is set.
    for (const el of path)
      if (el !== root.current && el !== row && row.contains(el)) el.setAttribute('data-ac-path', '');
    row.setAttribute('data-ac-home','');
    row.toggleAttribute('data-ac-remote', remote);
    // Keep the native model trigger. Only local access presets are inapplicable.
    const stack = row.parentElement;
    stack?.toggleAttribute('data-ac-remote-hero', remote);
    return () => {
      row.removeAttribute('data-ac-remote');
      row.removeAttribute('data-ac-home');
      for (const el of path) el.removeAttribute('data-ac-path');
      stack?.removeAttribute('data-ac-remote-hero');
    };
  }, [root, remote]);
}

export function AgentChoice({ draft, load, open, warm, remember, browse, pickLocal }) {
  const selection = useSyncExternalStore(draft.subscribe, draft.get);
  const [menu, setMenu] = useState('');
  const [catalog, setCatalog] = useState();
  const [folderStart, setFolderStart] = useState();
  const [addingFolder, setAddingFolder] = useState(false);
  const [error, setError] = useState('');
  const root = useRef(null),
    projectSeat = useRef(null);
  const refreshCatalog = menu === 'agent' || menu === 'recent';
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setCatalog(value);
        setError('');
      },
      (e) => {
        if (!controller.signal.aborted) setError(e.message);
      },
    );
    return () => controller.abort();
  }, [load, refreshCatalog]);
  const devices = catalog?.devices || [];
  const online = devices.filter((d) => d.online);
  const picked = devices.find((d) => d.id === selection.deviceId);
  const deviceId = picked?.online ? picked.id : undefined;
  useEffect(() => {
    if (!deviceId) return;
    void draft.loadCatalog(picked);
  }, [deviceId, draft, picked]);
  const remote = !!selection.deviceId;
  const native = !remote && !!catalog?.nativeRoots && !!draft.cwd;
  const multiProject = picked && (['codex','codex-local','kimi','claude'].includes(picked.provider) ||
    (draft.catalog?.id === picked.id && draft.catalog.choices?.multiProject));
  const extras = !remote && selection.nativeCwd !== draft.cwd ? [] : selection.additionalDirs || [];
  useHeroRow(root, remote);
  const close = useCallback(() => setMenu(''), []);
  // Choosing an Agent also chooses where it last worked; the project seat changes it.
  function chooseAgent(id) {
    setMenu('');
    if (id === 'dsh') { remember({}); return draft.select({}); }
    const device = devices.find((d) => d.id === id);
    if (!device) return;
    if (device.id === selection.deviceId) {
      if (!selection.cwd) chooseFolder(device);
      return;
    }
    if (['hermes-web', 'openclaw'].includes(device.provider)) return draft.select({deviceId:id,cwd:'/'},device);
    if (device.provider === 'cursor') {
      draft.select({deviceId:id,cwd:''},device);
      return setMenu('project');
    }
    const cwd = device.projects[0];
    draft.select(cwd ? { deviceId: device.id, cwd } : { deviceId: device.id, cwd: '', manual: true }, device);
    if (!cwd) chooseFolder(device);
  }
  function chooseFolder(device) {
    if (['opencode-web','cursor'].includes(device.provider)) setMenu('project');
    else if (canBrowse(device)) openFolders();
    else if (device.local && isACP(device.provider) && pickLocal) void pickLocal();
  }
  function openFolders(initial, adding=false) {
    setAddingFolder(adding);
    setFolderStart(initial);
    setMenu('folders');
  }
  function toggle(path) {
    const current = draft.get();
    if (native && !current.deviceId && !current.sending && path && path!=='/' && path!==draft.cwd) {
      draft.select({...current,nativeCwd:draft.cwd,additionalDirs:extras.includes(path)?extras.filter(p=>p!==path):[...extras,path]});
      return;
    }
    if (!path || path === '/' || current.deviceId !== picked?.id || current.sending || current.cwd === path) return;
    const dirs = current.additionalDirs || [];
    draft.select({...current, additionalDirs:dirs.includes(path) ? dirs.filter(p=>p!==path) : [...dirs,path]});
  }
  async function chooseProject(choice, adding=false) {
    if ((choice.manual || choice.browse) && canBrowse(picked))
      return openFolders(choice.cwd || selection.cwd || undefined, adding);
    close();
    if (choice.manual && picked?.local && pickLocal && await pickLocal(adding)) return;
    if (adding) {
      if (!choice.cwd) return setError('请从项目列表选择附加目录');
      if (!selection.additionalDirs?.includes(choice.cwd)) toggle(choice.cwd);
      return;
    }
    const current = draft.get();
    if (current.deviceId !== picked?.id || current.sending) return;
    draft.select({ ...current, manual: !!choice.manual, cwd: choice.cwd });
    projectSeat.current?.focus();
  }
  const agentItems = [
    { id: 'dsh', label: menuLabel('当前 DSH', '本机'), icon: <Mark provider="deepseek" /> },
    ...(online.length ? [{ id: 'sep', type: 'separator' }] : []),
    ...online.map((d) => ({ id: d.id, label: <span onPointerEnter={() => { if (d.provider === 'kimi' || d.provider === 'codex') warm(d); }}>{menuLabel(d.agent, shortDevice(d.device))}</span>, icon: <Mark provider={d.provider} /> })),
    ...(!online.length
      ? [{ id: 'status', label: error || (catalog ? '暂无在线 Agent' : '正在读取…'), disabled: true }]
      : []),
  ];
  return (
    <div className="ac-toolbar" ref={root}>
      <Menu
        dense
        portal
        align="start"
        open={menu === 'agent'}
        onClose={close}
        selectedId={selection.deviceId || 'dsh'}
        anchor={
          <button
            className="ac-seat"
            type="button"
            title={remote && picked ? picked.agent + ' · ' + picked.device : '在本机 DSH 中运行'}
            aria-label="选择执行 Agent"
            aria-haspopup="menu"
            aria-expanded={menu === 'agent'}
            disabled={selection.sending}
            onClick={() => setMenu(menu === 'agent' ? '' : 'agent')}
          >
            <Mark provider={remote ? picked?.provider : 'deepseek'} />
            <span>{remote ? (picked ? picked.agent + ' · ' + shortDevice(picked.device) : 'Agent 已离线') : '当前 DSH'}</span>
            <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
          </button>
        }
        items={agentItems}
        onSelect={chooseAgent}
      />
      {native && <button type="button" ref={projectSeat} className="ac-seat" disabled={selection.sending}
        aria-label="附加项目" aria-haspopup="dialog" aria-expanded={menu==='native'} onClick={()=>setMenu(menu==='native'?'':'native')}>
        {extras.length?'＋'+extras.length+' 个项目':'＋ 添加项目'}
      </button>}
      {native && menu==='native' && <ProjectPopover anchor={projectSeat}
        device={{provider:'dsh',id:'dsh',local:true,label:'本机',agent:'DSH',projects:catalog.nativeRoots,multiProject:true}}
        selection={{cwd:draft.cwd,additionalDirs:extras}} toggle={toggle} onClose={close}
        onPick={async()=>{close();if (!pickLocal || !await pickLocal(true)) setError('可在搜索栏粘贴项目绝对路径')}}/>}
      {remote && picked && !['hermes-web','openclaw'].includes(picked.provider) && (
        <button
          ref={projectSeat}
          className="ac-seat"
          type="button"
          title={[selection.cwd,...(selection.additionalDirs||[])].join('\n')}
          aria-label="选择项目"
          aria-haspopup="dialog"
          aria-expanded={menu === 'project' || menu === 'folders'}
          disabled={selection.sending}
          onClick={() => !picked.projects.length && canBrowse(picked) ? openFolders(selection.cwd) : setMenu(menu === 'project' ? '' : 'project')}
        >
          <IconFolderCloseRegular size={15} aria-hidden="true" />
          <span>{picked.provider === 'cursor' ? selection.cwd?.slice(1) || '选择仓库' : selection.manual ? (canBrowse(picked) ? '选择项目' : '其他路径') : leaf(selection.cwd) || '选择项目'}{selection.additionalDirs?.length ? ' +'+selection.additionalDirs.length : ''}</span>
          <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
        </button>
      )}
      {!!catalog?.recent?.length && <Menu dense portal align="start" open={menu === 'recent'} onClose={close}
        anchor={<button type="button" disabled={selection.sending} className="ac-seat" onClick={() => setMenu(menu === 'recent' ? '' : 'recent')}>最近<IconChevronDownOutlineRegular size={12}/></button>}
        items={[...devices.filter(d => d.online && d.projects.length).slice(0,6).map(d => ({
          id:'project:'+d.id, label:menuLabel('新建 · '+leaf(d.projects[0]),d.label), icon:<Mark provider={d.provider}/> })),
          {id:'divider',type:'separator'}, ...catalog.recent.map(r => { const d = devices.find(x => x.id === r.deviceId);
            return { id:r.id, label:menuLabel(r.title, [d?.label,leaf(r.cwd)].join(' · ')), icon:<Mark provider={d?.provider}/> }; })]}
        onSelect={id => { close(); if (id.startsWith('project:')) {
            const d = devices.find(v=>v.id===id.slice(8)); if(d) draft.select({deviceId:d.id,cwd:d.projects[0]}, d);
          } else open(id); }}/>}
      {(error || draft.catalog?.error) && <small role="alert">{error || draft.catalog.error}</small>}
      {menu === 'project' && picked && (
        <ProjectPopover key={picked.id} anchor={projectSeat} device={{...picked,multiProject}} selection={selection} toggle={toggle} onPick={chooseProject} onClose={close} />
      )}
      {menu === 'folders' && canBrowse(picked) && (
        <ProjectPicker key={picked.id} device={picked} browse={browse} initial={folderStart}
          cancel={close} choose={cwd => chooseProject({ cwd }, addingFolder)} />
      )}
      {remote && picked && selection.manual && !canBrowse(picked) && (
        <Input
          className="ac-manual-path"
          aria-label="目标设备上的项目路径"
          placeholder="项目绝对路径，例如 /Users/me/app"
          autoFocus
          value={selection.cwd || ''}
          disabled={selection.sending}
          onChange={(e) => draft.select({ ...selection, cwd: e.target.value })}
        />
      )}
    </div>
  );
}

import { projectOptions } from '@agento/core/agent-profiles';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { rpc } from './requests.jsx';
import { brandIcon } from './brand.mjs';
import { ProjectPicker } from './project-picker.jsx';

const leaf = (p) => p.split('/').filter(Boolean).at(-1);
const compact = (p) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
const strokes = {
  search: 'M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM10.5 10.5 14 14',
  close: 'M4 4l8 8M12 4l-8 8',
  add: 'M3 8h10M8 3v10',
  check: 'm3 8 3 3 7-7',
  stack: 'm8 2 6 3-6 3-6-3 6-3Zm-6 6 6 3 6-3M2 11l6 3 6-3',
  up: 'm3 8 5-5 5 5M8 3v10',
};
const Icon = ({ name }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={strokes[name]} />
  </svg>
);

function Label({ path, name }) {
  return (
    <span className="ac-ws-label" title={path}>
      <span>{name || leaf(path)}</span>
      <small>{compact(path)}</small>
    </span>
  );
}

// Keep a private edit buffer. Only the final confirmation changes the destination.
export function WorkspaceDialog({ device, names = projectOptions(device).named, selection, browse, browseLocal, cancel, apply }) {
  const native = device.provider === 'dsh',
    remote = !device.local;
  const heading = native ? '附加目录' : '选择工作区';
  const dialog = useRef(null),
    search = useRef(null),
    list = useRef(null);
  const [roots, setRoots] = useState(() =>
    [selection.cwd, ...(selection.additionalDirs || [])].filter((p) => p?.startsWith('/') && p !== '/'),
  );
  const [name, setName] = useState(selection.workspaceName || '');
  const [saved, setSaved] = useState(selection.workspaceId);
  const [spaces, setSpaces] = useState(null);
  const [visited, visit] = useState([]);
  const [query, filter] = useState('');
  const [folder, open] = useState(null);
  const [error, fail] = useState('');
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    search.current.focus();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!names) return;
    const c = new AbortController();
    rpc('tools', { action: 'namedWorkspaces', deviceId: device.id }, c.signal).then(
      (rows) => {
        if (!c.signal.aborted) setSpaces(rows);
      },
      () => {
        if (!c.signal.aborted) setSpaces(false);
      },
    );
    return () => c.abort();
  }, [device.id, names]);
  const q = query.trim(),
    match = (s) => s.toLowerCase().includes(q.toLowerCase());
  const paths = [...new Set([...visited, ...device.projects, ...roots])].filter(
    (p) => p?.startsWith('/') && p !== '/' && match(p),
  );
  const matches = (spaces || []).filter((w) => match(w.name) || w.roots.some(match));
  const pathQuery = (q.startsWith('/') || (remote && q.startsWith('~/')));
  function edit(next) {
    if (next.length > 65) return fail('最多添加 64 个附加目录');
    fail('');
    setRoots(next);
    if (saved) {
      setSaved(undefined);
      setName('');
    }
  }
  function toggle(path) {
    if (native && path === roots[0]) return;
    edit(roots.includes(path) ? roots.filter((p) => p !== path) : [...roots, path]);
  }
  function add(...paths) {
    const valid = [];
    for (const path of paths) {
      const p = path?.replace(/\/+$/, '');
      if (!p) continue;
      if (!p.startsWith('/') || p.split('/').some((k) => k === '..' || k === '.'))
        return fail('请选择有效的项目绝对路径');
      if (!valid.includes(p)) valid.push(p);
    }
    if (!valid.length) return;
    visit((v) => [...valid, ...v.filter((k) => !valid.includes(k))]);
    const next = [...roots, ...valid.filter((p) => !roots.includes(p))];
    if (next.length !== roots.length) edit(next);
    filter('');
  }
  async function choose() {
    if (remote) return open(pathQuery ? q : roots[0] || '');
    if (pathQuery) return add(q);
    try {
      if (browseLocal) {
        add(await browseLocal());
        return;
      }
    } catch {
      /* Web without a host picker */
    }
    fail('请在搜索框粘贴本机目录的绝对路径');
    search.current.focus();
  }
  function select(w) {
    setRoots(w.roots);
    setSaved(w.id);
    setName(w.name);
    fail('');
  }
  function enter(e) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list.current.querySelector('button:not(:disabled)')?.focus();
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (pathQuery) void choose();
    else if (matches.length) select(matches[0]);
    else if (paths.length) toggle(paths[0]);
  }
  function move(e) {
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const rows = [...list.current.querySelectorAll('button:not(:disabled)')];
    const i = rows.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1);
    if (i < 0) search.current.focus();
    else rows[i]?.focus();
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="ac-ws"
      aria-label={heading}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) cancel();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{heading}</strong>
        <span>
          <img width="16" height="16" src={brandIcon(device.provider)} alt="" />
          {device.label}
        </span>
        <button type="button" aria-label="关闭" onClick={cancel}>
          <Icon name="close" />
        </button>
      </header>
      <div className="ac-ws-grid">
        <section>
          <label className="ac-ws-search">
            <Icon name="search" />
            <input
              ref={search}
              aria-label="搜索项目"
              placeholder={'搜索项目或粘贴目录路径'}
              value={query}
              onChange={(e) => {
                filter(e.target.value);
                fail('');
                list.current.scrollTop = 0;
              }}
              onKeyDown={enter}
            />
          </label>
          <div className="ac-ws-scroll" ref={list} onKeyDown={move}>
            {pathQuery && (
              <button className="ac-ws-row" onClick={choose}>
                <Icon name="add" />
                <Label path={q} name={remote ? '前往目录' : '添加目录'} />
              </button>
            )}
            {!!matches.length && <h4>已有工作区</h4>}
            {matches.map((w) => (
              <button
                className="ac-ws-row"
                key={w.id}
                onClick={() => select(w)}
                aria-pressed={saved === w.id}
              >
                <Icon name="stack" />
                <Label name={w.name} path={w.roots.map(leaf).join(' · ')} />
                <small>{w.roots.length} 个目录</small>
              </button>
            ))}
            {!!paths.length && <h4>{q ? '匹配目录' : '最近项目'}</h4>}
            {paths.map((p) => (
              <button
                key={p}
                className="ac-ws-row"
                aria-pressed={roots.includes(p)}
                disabled={native && p === roots[0]}
                onClick={() => toggle(p)}
              >
                <IconFolderCloseRegular size={17} />
                <Label path={p} />
                <span className="ac-ws-mark">
                  <Icon name={roots.includes(p) ? 'check' : 'add'} />
                </span>
              </button>
            ))}
            {!paths.length && !matches.length && !pathQuery && (
              <p>{q ? '没有匹配的项目' : '浏览目录，选择第一个项目'}</p>
            )}
          </div>
          <button className="ac-ws-browse" onClick={choose}>
            <IconFolderCloseRegular size={16} />
            {remote ? '浏览远程目录…' : pathQuery ? '添加此路径' : '选择本机文件夹…'}
          </button>
        </section>
        <section>
          {names && (spaces !== false || name) && (
            <label className="ac-ws-name">
              工作区名称
              <input
                aria-label="工作区名称"
                placeholder="选填，命名后可复用"
                maxLength={100}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setSaved(undefined);
                }}
              />
            </label>
          )}
          <h4>{'已选目录'} · {roots.length}</h4>
          <div className="ac-ws-scroll">
            {roots.map((p, i) => (
              <div key={p} className="ac-ws-row">
                <IconFolderCloseRegular size={16} />
                <Label path={p} />
                {!i && <span className="ac-ws-primary">{'主目录'}</span>}
                {(!native || i > 0) && (
                  <>
                    {i > 0 && !native && (
                      <button
                        title="设为主目录"
                        aria-label={'设为主目录 ' + leaf(p)}
                        onClick={() => edit([p, ...roots.filter((k) => k !== p)])}
                      >
                        <Icon name="up" />
                      </button>
                    )}
                    <button title="移除" aria-label={'移除 ' + leaf(p)} onClick={() => toggle(p)}>
                      <Icon name="close" />
                    </button>
                  </>
                )}
              </div>
            ))}
            {!roots.length && <p>{'先选择一个项目作为主目录。'}</p>}
            {roots.length === 1 && (
              <p>
                {native ? '在左侧勾选本次对话可以写入的其他目录。' : '点击项目添加目录，移除主目录可重新选择。'}
              </p>
            )}
          </div>
        </section>
      </div>
      <footer>
        <small role="status">
          {error ||
            (names && spaces === false
              ? '暂时无法读取命名工作区'
              : name.trim()
                ? saved
                  ? '使用已有工作区'
                  : '发送时创建或复用同名工作区'
                : native ? '附加目录仅对本次会话开放写入' : '仅用于本次对话')}
        </small>
        <button onClick={cancel}>取消</button>
        <button
          className="ac-ws-apply"
          disabled={!roots.length || (!!name.trim() && !spaces)}
          onClick={() => {
            try {
              apply(roots, name.trim(), saved);
            } catch (e) {
              fail(e.message);
            }
          }}
        >
          {native ? '确定' : '使用工作区'}
        </button>
      </footer>
      {folder !== null && (
        <ProjectPicker
          device={device}
          initial={folder || undefined}
          browse={browse}
          cancel={() => open(null)}
          choose={(p) => {
            open(null);
            add(p);
          }}
          chosen={roots}
          chooseMany={(paths) => {
            open(null);
            add(...paths);
          }}
        />
      )}
    </dialog>,
    document.body,
  );
}

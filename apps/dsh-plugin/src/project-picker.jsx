import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { brandIcon } from './brand.mjs';

const parent = path => path.replace(/\/[^/]+\/?$/, '') || '/';
const child = (path, name) => (path === '/' ? '' : path) + '/' + name;

// This is a remote directory, not a file upload. Only commit a directory
// confirmed by the selected device, never the unverified contents of the input.
export function ProjectPicker({ device, initial, browse, cancel, choose, chooseMany, chosen = [] }) {
  const dialog = useRef(null), list = useRef(null);
  const [target, navigate] = useState({ path: initial || undefined });
  const [input, setInput] = useState(initial || '');
  const [page, setPage] = useState(null);
  const [error, fail] = useState('');
  const [hidden, showHidden] = useState(false);
  const [filter, search] = useState('');
  // Folders checked across directories. Only paths the device listed are kept.
  const [picked, pick] = useState([]);
  const pending = !page && !error;
  const path = page?.path || target.path || '';
  const request = useRef();
  const go = path => {
    request.current?.abort();
    setPage(null);
    fail('');
    search('');
    setInput(path || '');
    navigate({ path });
  };
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    async function read() {
      let path = target.path;
      if (path?.startsWith('~/')) {
        const home = await browse(device.id, undefined, signal);
        if (signal.aborted) return;
        path = child(home.path, path.slice(2));
      }
      const result = await browse(device.id, path, signal);
      if (signal.aborted) return;
      setInput(result.path);
      setPage(result);
      if (list.current) list.current.scrollTop = 0;
    }
    read().catch(e => { if (!signal.aborted) fail(e.message || '目录加载失败'); });
    return () => controller.abort();
  }, [device.id, target, browse]);
  const q = filter.trim().toLowerCase();
  const folders = page?.folders.filter(name => (hidden || !name.startsWith('.') || q.startsWith('.')) &&
    name.toLowerCase().includes(q)) || [];
  const up = path.startsWith('/') && path !== '/';
  function move(e) {
    if (e.nativeEvent.isComposing) return;
    const current = e.target;
    if (current.tagName !== 'BUTTON') return;
    const items = [...list.current.querySelectorAll('.ac-folder-list > button, .ac-folder-row > button')], i = items.indexOf(current);
    if (e.key === 'ArrowDown') (items[i + 1] || current).focus();
    else if (e.key === 'ArrowUp') (items[i - 1] || current).focus();
    else if (e.key === 'ArrowRight') current.click();
    else if (e.key === 'ArrowLeft' && up) go(page?.parent || parent(path));
    else return;
    e.preventDefault();
  }
  return createPortal(
    <dialog ref={dialog} className="ac-folders" aria-label={device.local ? '选择项目目录' : '选择远程项目目录'} onCancel={e => { e.preventDefault(); e.stopPropagation(); cancel(); }}
      onKeyDown={e => e.stopPropagation()} onClick={e => { if (e.target === dialog.current) cancel(); }}>
      <div>
        <header>
          <strong>选择项目文件夹</strong>
          <span title={device.label}><img src={brandIcon(device.provider)} alt="" height={15} width={15} />{device.label}</span>
        </header>
        <form onSubmit={e => { e.preventDefault(); if (input.trim()) go(input.trim()); }}>
          <button type="button" onClick={() => go(undefined)}>主目录</button>
          <button type="button" disabled={!up} onClick={() => go(page?.parent || parent(path))}>上一级</button>
          <input aria-label={device.local ? '目录路径' : '远程目录路径'} placeholder={device.local ? '输入目录路径' : '输入远程路径'} disabled={pending} value={input} onChange={e => setInput(e.target.value)} />
          <button disabled={pending || !input.trim()}>前往</button>
        </form>
        <input type="search" placeholder="筛选文件夹" aria-label="筛选文件夹" value={filter}
          onChange={e => search(e.target.value)} onKeyDown={e => {
            if (e.key === 'ArrowDown') list.current?.querySelector('button')?.focus();
          }} />
        <div className="ac-folder-list" aria-busy={pending} ref={list} onKeyDown={move}>
          {pending ? <p role="status">{device.local ? '正在读取目录…' : '正在读取远程目录…'}</p> : error ? (
            <p role="alert">{error} <button onClick={() => go(target.path)}>重试</button></p>
          ) : folders.length ? folders.map(name => {
            const full = page?.paths?.get(name) || child(path, name);
            const added = chosen.includes(full), checked = added || picked.includes(full);
            const open = <button key={name} title={name} onClick={() => go(full)}>
              <IconFolderCloseRegular size={17} /><span>{name}</span><span aria-hidden="true">›</span>
            </button>;
            if (!chooseMany) return open;
            return <div key={name} className="ac-folder-row">
              <input type="checkbox" aria-label={'勾选 ' + name} checked={checked} disabled={added}
                onChange={e => pick(v => e.target.checked ? [...v, full] : v.filter(p => p !== full))} />
              {open}
            </div>;
          }) : <p>{filter ? '没有匹配的文件夹' : '没有可见的子文件夹'}</p>}
          {page?.truncated && <p>目录较多，可输入完整路径前往。</p>}
        </div>
        <footer>
          <label><input type="checkbox" checked={hidden} onChange={e => showHidden(e.target.checked)} />显示隐藏目录</label>
          <button onClick={cancel}>取消</button>
          {chooseMany && <button className="ac-folder-confirm" disabled={!picked.length}
            onClick={() => chooseMany(picked)}>{picked.length ? '添加已勾选的 ' + picked.length + ' 个' : '勾选文件夹'}</button>}
          <button className={chooseMany ? '' : 'ac-folder-confirm'} disabled={!page || input !== page.path || path === '/'}
            onClick={() => choose(page.path)}>选择此目录</button>
        </footer>
      </div>
    </dialog>, document.body);
}

import { projectOptions, sourceAgent } from '@agento/core/agent-profiles';
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderOpen,
  Plus,
  X,
  Check,
  Eye,
  EyeOff,
  Monitor,
  Bot,
  Search,
  ArrowUpToLine,
} from 'lucide-react';

const group = (d) => sourceAgent(d)?.replace(/-local$/, '');
const online = (d) => d.online && !d.reconnecting && !d.pairingRequired;
const status = (d) =>
  d.pairingRequired ? '需配对' : d.verifying ? '验证中' : d.reconnecting ? '重连中' : !d.online ? '离线' : '';
const basename = (p) => p.split('/').pop();
const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';

export function AgentDevice({ devices, value, change, native = false, missing }) {
  const device = devices.find((d) => d.id === value);
  const types = new Map(devices.map((d) => [group(d), d.agent || d.label.split(' · ')[0]]));
  const selected = device ? group(device) : '';
  const list = devices.filter((d) => group(d) === selected);
  return (
    <div className="kb-pair kb-env">
      <label>
        Agent
        <span>
          <Bot size={16} />
          <select
            aria-label="Agent"
            value={selected}
            onChange={(e) => {
              const matches = devices.filter((d) => group(d) === e.target.value);
              change((matches.find(online) || matches[0])?.id || '');
            }}
          >
            {native && <option value="">DSH</option>}
            {!native && !device && (
              <option value="" disabled>
                选择 Agent
              </option>
            )}
            {[...types].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </span>
      </label>
      <label>
        设备
        <span>
          <Monitor size={16} />
          <select
            aria-label="设备"
            disabled={!device}
            value={value || ''}
            onChange={(e) => change(e.target.value)}
          >
            {!device && (
              <option value={value || ''}>
                {value ? (missing || '原设备') + ' · 等待连接' : native ? '本机' : '选择设备'}
              </option>
            )}
            {list.map((d) => (
              <option key={d.id} value={d.id}>
                {d.provider === 'relay' && '转发 · '}{d.device || d.label.split(' · ').at(-1)}
                {status(d) && ' · ' + status(d)}
              </option>
            ))}
          </select>
        </span>
      </label>
    </div>
  );
}

function Path({ path }) {
  return (
    <span className="kb-path" title={path}>
      <strong>{basename(path)}</strong>
      <small>{parent(path)}</small>
    </span>
  );
}

export function Projects({ device, rpc, ctx, paths, change, multiple, fixed = false }) {
  const [open, show] = useState(false);
  const ready = device && online(device);
  const multi = !!multiple;
  return (
    <section className="kb-projects">
      <div className="kb-line">
        <span>工作区{paths.length > 1 ? ' · ' + paths.length + ' 个项目' : ''}</span>
        {paths.length > 0 && (
          <button disabled={!ready} onClick={() => show(true)}>
            {multi ? (
              <>
                <Plus size={15} />
                添加项目
              </>
            ) : (
              '更换项目'
            )}
          </button>
        )}
      </div>
      {!paths.length ? (
        <button className="kb-choose" disabled={!ready} onClick={() => show(true)}>
          <FolderOpen size={16} />
          选择项目
          <ChevronRight size={15} />
        </button>
      ) : (
        <div className="kb-roots">
          {paths.map((path, i) => (
            <div key={path}>
              <Folder size={17} />
              <Path path={path} />
              {i === 0 ? (
                <small>主目录</small>
              ) : (
                !fixed && (
                  <button
                    disabled={!ready}
                    title="设为主目录"
                    aria-label={'设为主目录 ' + basename(path)}
                    onClick={() => change([path, ...paths.filter((p) => p !== path)])}
                  >
                    <ArrowUpToLine size={15} />
                  </button>
                )
              )}
              {(!fixed || i > 0) && (
                <button
                  title="移除项目"
                  aria-label={'移除 ' + basename(path)}
                  onClick={() => change(paths.filter((p) => p !== path))}
                >
                  <X size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {open && ready && (
        <Picker
          key={device.id}
          {...{ device, ctx, rpc, multi, paths, fixed }}
          close={() => show(false)}
          commit={(next) => {
            change(next);
            show(false);
          }}
        />
      )}
    </section>
  );
}

function Picker({ device, ctx, rpc, multi, paths, fixed, close, commit }) {
  const modal = useRef(null);
  const [chosen, set] = useState(paths),
    [filter, search] = useState(''),
    [hidden, reveal] = useState(false);
  const remote = !device.local && projectOptions(device).browse;
  const [location, go] = useState(() => (!device.projects.length && remote ? {} : null));
  const [data, update] = useState(null),
    [error, fail] = useState('');
  useLayoutEffect(() => {
    const node = modal.current;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!location) return;
    let active = true;
    rpc(
      'projectFolders',
      { action: 'projectFolders', deviceId: device.id, path: location.path },
      'agent-connect/tools',
    )
      .then((v) => {
        if (active) update(v);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [location, device.id, rpc]);
  const enter = (path) => {
    search('');
    fail('');
    update(null);
    go(path === null ? null : { path });
  };
  const toggle = (p) =>
    fixed && p === paths[0]
      ? undefined
      : set((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : multi ? [...prev, p] : [p]));
  const rows = (
    location
      ? (data?.folders || [])
          .filter((f) => hidden || !f.startsWith('.'))
          .map((f) => data.path.replace(/\/$/, '') + '/' + f)
      : device.projects
  ).filter((p) => p.toLowerCase().includes(filter.toLowerCase()));
  const here = data?.path;
  return (
    <dialog
      ref={modal}
      className="kb-picker"
      aria-label="选择工作区项目"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onClick={(e) => {
        if (e.target === modal.current && e.clientX !== 0) {
          const r = e.target.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
        }
      }}
    >
      <div className="kb-line">
        <h3>选择项目</h3>
        <small>{device.label}</small>
        <button aria-label="关闭目录选择" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="kb-line">
        <button aria-pressed={!location} onClick={() => enter(null)}>
          最近项目
        </button>
        {remote && (
          <button aria-pressed={!!location} onClick={() => enter(here || chosen[0] || device.projects[0])}>
            浏览目录
          </button>
        )}
        {device.local && (
          <button
            onClick={async () => {
              try {
                const p = await ctx.uiWorkspace.pickDirectory();
                if (p?.startsWith('/') && p !== '/') commit(multi ? [...new Set([...chosen, p])] : [p]);
              } catch {
                fail('当前 DSH 无法打开本机目录选择器');
              }
            }}
          >
            浏览本机…
          </button>
        )}
        {location && (
          <button
            title={hidden ? '隐藏点目录' : '显示隐藏目录'}
            aria-label="显示隐藏目录"
            aria-pressed={hidden}
            onClick={() => reveal(!hidden)}
          >
            {hidden ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
        )}
      </div>
      {here && (
        <div className="kb-line kb-here">
          <button aria-label="上一级" disabled={here === '/'} onClick={() => enter(parent(here))}>
            <ArrowUp size={16} />
          </button>
          <span title={here}>{here}</span>
          <button disabled={here === '/' || chosen.includes(here)} onClick={() => toggle(here)}>
            {chosen.includes(here) ? '已选择' : '选择当前目录'}
          </button>
        </div>
      )}
      <div className="kb-search-path">
        <Search size={15} />
        <input placeholder="筛选项目或目录" value={filter} onChange={(e) => search(e.target.value)} />
      </div>
      <div className="kb-dir-list" key={here || 'recent'}>
        {error ? (
          <p role="alert">{error}</p>
        ) : location && !data ? (
          <p>正在读取设备目录…</p>
        ) : (
          !rows.length && <p>{filter ? '没有匹配的目录' : location ? '没有可见子目录' : '暂无最近项目'}</p>
        )}
        {rows.map((p) => (
          <div key={p} data-picked={chosen.includes(p)}>
            <button
              aria-pressed={chosen.includes(p)}
              onClick={() => toggle(p)}
              disabled={(fixed && paths[0] === p) || (!chosen.includes(p) && chosen.length >= 65)}
            >
              <Folder size={17} />
              {location ? <span>{basename(p)}</span> : <Path path={p} />}
              {chosen.includes(p) ? <Check size={16} /> : <Plus size={16} />}
            </button>
            {remote && (
              <button title="打开目录" aria-label={'打开 ' + basename(p)} onClick={() => enter(p)}>
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        ))}
        {data?.truncated && <p>仅显示前 2000 个目录</p>}
      </div>
      <div className="kb-selected">
        {chosen.map((p, i) => (
          <button key={p} title={p} disabled={fixed && i === 0} onClick={() => toggle(p)}>
            <span>
              {!i ? '主 · ' : ''}
              {basename(p)}
            </span>
            {(!fixed || i !== 0) && <X size={13} />}
          </button>
        ))}
      </div>
      <div className="kb-line kb-confirm">
        <small>{multi ? '首个项目为主目录' : '请选择一个项目'}</small>
        <button onClick={close}>取消</button>
        <button
          className="kb-major"
          disabled={!chosen.length || chosen.length > 65}
          onClick={() => commit(chosen)}
        >
          使用所选{chosen.length ? ' (' + chosen.length + ')' : ''}
        </button>
      </div>
    </dialog>
  );
}

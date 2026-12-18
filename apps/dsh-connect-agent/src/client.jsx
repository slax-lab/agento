import React, { useState, useEffect, useRef } from 'react';
import css from './style.css';
import { labels, stages } from './stages.mjs';

export const inject = ['slots', 'uiWorkspace'];
const paths = {
  board: 'M3 4h18v16H3z M9 4v16M15 4v16 M5 8h2m4 0h2m4 0h2',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18L18 6',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  sync: 'M20 10a8 8 0 0 0-14-4L3 9m0-6v6h6m-5 5a8 8 0 0 0 14 4l3-3m0 6v-6h-6',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  collapse: 'M9 6l6 6-6 6',
  expand: 'm6 9 6 6 6-6',
  link: 'M8 8H4v12h12v-4M13 4h7v7M20 4 9 15',
  flag: 'M5 21V4c5-4 9 4 14 0v10c-5 4-9-4-14 0',
  agent: 'M4 7h16v12H4zM12 7V3m-2 0h4M8 12v2m8-2v2M1 11v4m22-4v4',
  flow: 'M4 4h6v6H4zM14 14h6v6h-6zM7 10v5q0 2 2 2h5m-4-10h5q2 0 2 2v5',
  inbox: 'M2 13l4-9h12l4 9v7H2zM2 13h6l2 3h4l2-3h6',
  check: 'M5 12l4 4L19 6',
  cloud: 'M6 18a5 5 0 0 1 0-10 7 7 0 0 1 13 2 4 4 0 0 1-1 8z',
};
function Icon({ name = 'board', size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
async function rpc(action, input = {}, route = 'connect-kanban') {
  const r = await fetch('/api/' + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, action }),
  });
  if (!r.ok) throw Error('连接不可用 · ' + r.status);
  const data = await r.json();
  if (!data.ok) throw Error(data.error.message);
  return data.value;
}
const remote = (name, data = {}) => rpc(data.action, data, 'agent-connect/' + name);
const date = (t) =>
  new Date(t).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
function Source({ card: c }) {
  if (!c.source) return <span>本地</span>;
  return (
    <span className="kb-source">
      <Icon name={c.source.kind === 'task' ? 'check' : 'cloud'} size={13} />
      {c.source.name}
    </span>
  );
}
function SelectStage({ value, onChange, disabled }) {
  return (
    <select
      aria-label="任务状态"
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {stages.map((s, i) => (
        <option value={s} key={s}>
          {labels[i]}
        </option>
      ))}
    </select>
  );
}
function Settings({ data, run, close }) {
  const [v, set] = useState({ tasks: true, groups: [], ...data.settings });
  const [chats, populate] = useState([]);
  const patch = (x) => set({ ...v, ...x });
  const toggle = (key, label) => (
    <label className="kb-toggle">
      <input type="checkbox" checked={!!v[key]} onChange={(e) => patch({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  const group = (i, x) => patch({ groups: v.groups.map((g, j) => (i === j ? { ...g, ...x } : g)) });
  return (
    <>
      <h2>飞书连接</h2>
      <p>使用本机 lark-cli，沿用已登录的应用和用户。</p>
      <label>
        CLI 配置名
        <input
          value={v.profile || ''}
          placeholder="默认配置"
          onChange={(e) => {
            patch({ profile: e.target.value, groups: [] });
            populate([]);
          }}
        />
      </label>
      {toggle('enabled', '启用飞书同步')}
      <h3>收件箱</h3>
      {toggle('tasks', '指派给我的任务 · 每 2 分钟同步')}
      {toggle('dm', '发给应用机器人的私信')}
      <div className="kb-line">
        <b>群关键词</b>
        <button
          onClick={() =>
            run(async () => {
              const list = await rpc('groups', { profile: v.profile });
              populate(list);
              if (!list.length) throw Error('该机器人还没有加入群');
              if (!v.groups.length) patch({ groups: [{ id: '', words: '' }] });
            })
          }
        >
          加载群列表
        </button>
      </div>
      {v.groups.map((g, i) => (
        <div key={i} className="kb-group">
          <div className="kb-line">
            <select
              aria-label="飞书群"
              value={g.id}
              onChange={(e) =>
                group(
                  i,
                  chats.find((x) => x.id === e.target.value),
                )
              }
            >
              <option value="" disabled>
                选择机器人所在的群
              </option>
              {!chats.some((x) => x.id === g.id) && g.id && <option value={g.id}>{g.name}</option>}
              {chats.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <button
              aria-label="删除群规则"
              onClick={() => patch({ groups: v.groups.filter((_, j) => j !== i) })}
            >
              <Icon name="close" />
            </button>
          </div>
          <input
            placeholder="多个关键词用逗号分隔"
            value={g.words}
            onChange={(e) => group(i, { words: e.target.value })}
          />
        </div>
      ))}
      {chats.length > 0 && (
        <button onClick={() => patch({ groups: [...v.groups, { id: '', words: '' }] })}>
          <Icon name="plus" />
          添加群
        </button>
      )}
      <p>需订阅接收消息事件。没有全群消息权限时，群内仅匹配机器人能收到的 @ 消息。</p>
      <h3>回写授权</h3>
      {toggle('feedback', '以机器人身份给命中的原消息加表情、回复进度')}
      {toggle('writeTasks', '以我的身份同步任务完成与重开')}
      <p>启用后，手动操作与任务联动都会按上述授权回写。</p>
      {Object.values(data.status).map((s, i) => (
        <small key={i}>{s}</small>
      ))}
      <footer>
        {data.settings.enabled && data.settings.tasks && (
          <button onClick={() => run(() => rpc('sync'))}>
            <Icon name="sync" />
            同步任务
          </button>
        )}
        <button
          className="kb-major"
          onClick={() =>
            run(async () => {
              await rpc('settings', v);
              close();
            })
          }
        >
          保存设置
        </button>
      </footer>
    </>
  );
}
function Assignment({ c, run, close }) {
  const [info, load] = useState(),
    [devices, list] = useState([]),
    [target, pick] = useState(''),
    [project, choose] = useState(''),
    [model, select] = useState(''),
    [models, setModels] = useState([]),
    [folder, browse] = useState(),
    [error, fail] = useState('');
  const device = devices.find((d) => d.id === target);
  const current = target ? models : info?.models || [];
  useEffect(() => {
    let valid = true;
    rpc('catalog')
      .then(async (data) => {
        if (!valid) return;
        load(data);
        if (data.remote) {
          const result = await remote('targets');
          if (valid) list(result.devices);
        }
      })
      .catch((e) => {
        if (valid) fail(e.message);
      });
    return () => {
      valid = false;
    };
  }, []);
  useEffect(() => {
    let valid = true;
    if (target)
      remote('tools', { action: 'options', deviceId: target, modelsOnly: true })
        .then((data) => {
          if (valid) setModels(data.models || []);
        })
        .catch((e) => {
          if (valid) fail(e.message);
        });
    return () => {
      valid = false;
    };
  }, [target]);
  const [preset, setPreset] = useState('');
  const dirs = device
    ? [...new Set([...device.projects, ...(device.local ? info.projects.map((w) => w.path) : [])])].map(
        (path) => ({ id: path, path }),
      )
    : info?.projects || [];
  const open = (path) =>
    run(async () => browse(await remote('tools', { action: 'projectFolders', deviceId: target, path })));
  async function launch() {
    const m = current[Number(model)];
    const label = device?.label || info.presets.find((p) => p.id === preset)?.name || 'DSH';
    const result = await rpc('launch', {
      id: c.id,
      rev: c.rev,
      label,
      deviceId: target,
      workspaceId: project,
      cwd: project,
      preset,
      model: model ? m.id : '',
      provider: model ? m.provider : '',
    });
    if (result.draftId) {
      try {
        const sent = await remote('dispatch', result);
        if (!sent?.sessionId) throw Error(sent?.draftError?.message || '远程会话尚未确认');
        await rpc('bind', { id: c.id, key: result.requestKey, sid: sent.sessionId });
      } catch (e) {
        await rpc('failed', { id: c.id, key: result.requestKey });
        throw e;
      }
    }
    close();
  }
  return (
    <>
      <h2>指派 Agent</h2>
      <p>
        K-{c.id} · {c.title}
      </p>
      <label>
        执行设备与 Agent
        <select
          value={target}
          onChange={(e) => {
            pick(e.target.value);
            choose('');
            select('');
            setModels([]);
            browse(null);
            fail('');
          }}
        >
          <option value="">DSH · 本机</option>
          {devices.map((d) => (
            <option value={d.id} key={d.id} disabled={!d.online || d.reconnecting}>
              {d.label}
              {!d.online || d.reconnecting ? ' · 离线' : ''}
            </option>
          ))}
        </select>
      </label>
      {!device && !!info?.presets.length && (
        <label>
          Agent 预设
          <select value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="">默认预设</option>
            {info.presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        工作区
        <select value={project} onChange={(e) => choose(e.target.value)}>
          <option disabled value="">
            请选择工作区
          </option>
          {project && !dirs.some((d) => d.id === project) && <option value={project}>{project}</option>}
          {dirs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.path}
            </option>
          ))}
        </select>
      </label>
      {device && !device.local && ['codex', 'kimi'].includes(device.provider) && (
        <button onClick={() => open(project || undefined)}>浏览远程目录</button>
      )}
      {folder && (
        <div className="kb-group">
          <small>{folder.path}</small>
          <div className="kb-line">
            <button onClick={() => open(folder.parent || folder.path.replace(/\/[^/]+$/, '') || '/')}>
              上一级
            </button>
            <button
              onClick={() => {
                choose(folder.path);
                browse(null);
              }}
            >
              使用此目录
            </button>
          </div>
          <div className="kb-folders">
            {folder.folders.map((f) => (
              <button key={f} onClick={() => open(folder.path.replace(/\/$/, '') + '/' + f)}>
                {f}
              </button>
            ))}
          </div>
        </div>
      )}
      <label>
        模型
        <select value={model} onChange={(e) => select(e.target.value)}>
          <option value="">跟随 Agent 默认模型</option>
          {current.map((m, i) => (
            <option key={i} value={String(i)}>
              {[m.group || m.provider, m.name || m.id].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      </label>
      {error && <p>{error}</p>}
      <p>将在所选工作区用任务标题和描述新建对话，沿用 Agent 当前权限。外部任务请先核对内容。</p>
      <footer>
        <button
          className="kb-major"
          disabled={!project || !!folder || c.run?.live}
          onClick={() => run(launch)}
        >
          创建对话并执行 <Icon name="arrow" />
        </button>
      </footer>
    </>
  );
}
function Detail({ initial, data, run, ctx, close }) {
  const [v, set] = useState(initial),
    [logs, update] = useState([]),
    [assign, show] = useState(false);
  const patch = (x) => set({ ...v, ...x });
  const c = data.cards.find((t) => t.id === v.id);
  const rev = c?.rev;
  useEffect(() => {
    if (v.id)
      rpc('history', { id: v.id })
        .then(update)
        .catch(() => {});
  }, [v.id, rev]);
  const changed = !!c && c.rev !== v.rev;
  if (assign && !c) return <p>正在读取任务…</p>;
  if (assign && c) return <Assignment c={c} run={run} close={close} />;
  const s = c?.source;
  const url =
    s?.message && !s.dm
      ? 'https://applink.feishu.cn/client/chat/open?openChatId=' + encodeURIComponent(s.chat)
      : s?.url;
  const save = (start) =>
    run(async () => {
      const id = await rpc('edit', v);
      if (start) {
        set({ ...v, id });
        show(true);
      } else close();
    });
  return (
    <>
      <h2>{v.id ? 'K-' + v.id : '新建任务'}</h2>
      {s && (
        <div className="kb-line">
          <Source card={c} />
          {url && /^https:\/\/([\w-]+\.)*(feishu\.cn|larksuite\.com)\//i.test(url) && (
            <a href={url} target="_blank" rel="noreferrer">
              {s.message ? '打开群聊' : '打开任务'} ↗
            </a>
          )}
          <button onClick={() => run(() => navigator.clipboard.writeText(s.message || s.guid))}>
            复制来源 ID
          </button>
        </div>
      )}
      <input
        className="kb-title"
        aria-label="任务标题"
        autoFocus
        placeholder="任务标题"
        maxLength={180}
        value={v.title}
        onChange={(e) => patch({ title: e.target.value })}
      />
      <textarea
        placeholder="添加描述或给 Agent 的执行要求…"
        maxLength={12000}
        value={v.description}
        onChange={(e) => patch({ description: e.target.value })}
      />
      <div className="kb-line">
        <SelectStage disabled={c?.run?.live} value={v.stage} onChange={(stage) => patch({ stage })} />
        <button aria-pressed={!!v.priority} onClick={() => patch({ priority: !v.priority })}>
          <Icon name="flag" />
          优先
        </button>
      </div>
      {changed && <button onClick={() => set(c)}>任务有更新，点击重新载入</button>}
      {c?.run && (
        <div className="kb-group">
          <b>
            {c.run.label} · {c.run.status}
          </b>
          <small>{[c.run.model, c.run.cwd].filter(Boolean).join(' · ')}</small>
          <div className="kb-line">
            {c.run.sessionId && (
              <button
                onClick={() => {
                  ctx.uiWorkspace.openSession(c.run.sessionId);
                  close();
                }}
              >
                打开对话 <Icon name="link" />
              </button>
            )}
            {c.run.live && (
              <button
                onClick={() =>
                  run(async () => {
                    await rpc('detach', { id: c.id, rev: c.rev });
                    close();
                  })
                }
              >
                停止跟踪
              </button>
            )}
          </div>
        </div>
      )}
      <details open={!!initial.link || !!initial.follow}>
        <summary>
          <Icon name="flow" /> 完成后联动
        </summary>
        <label>
          新建后续任务
          <input
            value={v.follow || ''}
            maxLength={180}
            onChange={(e) => patch({ follow: e.target.value })}
            placeholder="例如，验收登录修复"
          />
        </label>
        <label>
          更新已有任务
          <select value={v.link || ''} onChange={(e) => patch({ link: e.target.value, linkStage: 'todo' })}>
            <option value="">不更新</option>
            {data.cards
              .filter((t) => t.id !== v.id)
              .map((t) => (
                <option value={t.id} key={t.id}>
                  K-{t.id} · {t.title}
                </option>
              ))}
          </select>
        </label>
        {!!v.link && <SelectStage value={v.linkStage} onChange={(linkStage) => patch({ linkStage })} />}
        <small>每次进入已完成时触发，包括飞书同步的完成事件。</small>
      </details>
      {logs.length > 0 && (
        <>
          <h3>活动记录</h3>
          <div className="kb-log">
            {logs.map((l, i) => (
              <div key={i}>
                <time>{date(l.at)}</time>
                {l.text}
              </div>
            ))}
          </div>
        </>
      )}
      <footer>
        <button disabled={!v.title.trim() || changed} onClick={() => save(false)}>
          {v.id ? '保存' : '创建任务'}
        </button>
        {!c?.run?.live && v.stage !== 'done' && (
          <button className="kb-major" disabled={!v.title.trim() || changed} onClick={() => save(true)}>
            <Icon name="agent" />
            保存并指派
          </button>
        )}
      </footer>
    </>
  );
}
function Panel({ ctx }) {
  const [data, set] = useState({ cards: [], settings: {}, status: {}, failures: [] }),
    [detail, open] = useState(null),
    [search, query] = useState(''),
    [filter, source] = useState(''),
    [collapsed, fold] = useState([]),
    [busy, lock] = useState(false),
    [error, warn] = useState(''),
    [over, highlight] = useState('');
  const revision = useRef(),
    dialog = useRef(),
    ticket = useRef(0);
  async function refresh() {
    const seq = ++ticket.current;
    const next = await rpc('list', { revision: revision.current });
    if (seq !== ticket.current) return;
    if (next.revision) revision.current = next.revision;
    set((d) =>
      !next.revision && JSON.stringify(next.status) === JSON.stringify(d.status) ? d : { ...d, ...next },
    );
  }
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) refresh().catch((e) => warn(e.message));
    };
    tick();
    const timer = setInterval(tick, 3500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (detail) dialog.current?.showModal();
  }, [detail]);
  async function run(fn) {
    if (busy) return;
    lock(true);
    warn('');
    try {
      await fn();
      await refresh();
    } catch (e) {
      warn(e.message);
      await refresh().catch(() => {});
    } finally {
      lock(false);
    }
  }
  const close = () => {
    warn('');
    open(null);
  };
  const add = (stage) => open({ stage, title: '', description: '' });
  const move = (c, stage) => run(() => rpc('move', { id: c.id, rev: c.rev, stage }));
  const shown = data.cards
    .filter(
      (c) =>
        (!filter || (c.source?.kind || 'local') === filter) &&
        [c.title, c.description, c.run?.label, c.run?.cwd, c.source?.name, 'K-' + c.id]
          .join(' ')
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    )
    .sort((a, b) => Number(!!b.priority) - Number(!!a.priority));
  const banner = error && (
    <button className="kb-error" onClick={() => warn('')}>
      {error} <Icon name="close" />
    </button>
  );
  return (
    <section className="kb">
      <header>
        <div className="kb-heading">
          <h1>任务看板</h1>
          <span>{shown.filter((c) => c.stage !== 'done').length} 项未完成</span>
        </div>
        <button onClick={() => open('settings')}>
          <i
            className={
              !data.settings.enabled
                ? ''
                : Object.values(data.status).some((x) =>
                      /失败|断开|无法|变化|异常|拒绝|漏收|登录|未找到/.test(x),
                    )
                  ? 'warn'
                  : 'on'
            }
          />
          飞书连接
        </button>
        <button className="kb-major" onClick={() => add('todo')}>
          <Icon name="plus" />
          新建任务
        </button>
      </header>
      <nav>
        {[
          ['', '全部'],
          ['message', '飞书消息'],
          ['task', '飞书任务'],
          ['local', '本地'],
        ].map(([k, title]) => (
          <button aria-pressed={filter === k} key={k} onClick={() => source(k)}>
            {title}
          </button>
        ))}
        <div className="kb-search">
          <Icon name="search" />
          <input
            aria-label="搜索任务"
            placeholder="搜索任务或工作区"
            value={search}
            onChange={(e) => query(e.target.value)}
          />
        </div>
      </nav>
      {!detail && banner}
      {data.failures.length > 0 && (
        <details>
          <summary>有 {data.failures.length} 条飞书回写需要处理</summary>
          <div className="kb-folders">
            {data.failures.map((f) => (
              <div className="kb-error" key={f.id}>
                K-{f.card} · {f.error}
                <button
                  disabled={!data.settings.enabled}
                  onClick={() => run(() => rpc('retry', { id: f.id }))}
                >
                  重试回写
                </button>
                <button onClick={() => run(() => rpc('dismiss', { id: f.id }))}>忽略</button>
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="kb-grid">
        {stages.map((stage, i) => {
          const cards = shown.filter((c) => c.stage === stage);
          const mini = collapsed.includes(stage);
          return (
            <section
              key={stage}
              className={'kb-col ' + stage + (mini ? ' mini' : '') + (stage === over ? ' over' : '')}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('application/x-kanban')) {
                  e.preventDefault();
                  highlight(stage);
                }
              }}
              onDrop={(e) => {
                highlight('');
                const card = shown.find(
                  (t) => String(t.id) === e.dataTransfer.getData('application/x-kanban'),
                );
                if (card) move(card, stage);
              }}
            >
              <div className="kb-line">
                <button
                  title={mini ? '展开' : '折叠'}
                  onClick={() => fold(mini ? collapsed.filter((x) => x !== stage) : [...collapsed, stage])}
                >
                  <i />
                  {labels[i]}
                  <em>{cards.length}</em>
                  <Icon name={mini ? 'collapse' : 'expand'} size={13} />
                </button>
                {!mini && (
                  <button aria-label={'添加到' + labels[i]} onClick={() => add(stage)}>
                    <Icon name="plus" />
                  </button>
                )}
              </div>
              {!mini && (
                <div className="kb-stack">
                  {cards.map((c) => (
                    <article
                      key={c.id}
                      tabIndex={0}
                      role="button"
                      draggable={!c.run?.live}
                      onDragStart={(e) => e.dataTransfer.setData('application/x-kanban', String(c.id))}
                      onDragEnd={() => highlight('')}
                      onClick={() => open(c)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && e.target === e.currentTarget) open(c);
                      }}
                    >
                      <div className="kb-line">
                        <span>K-{c.id}</span>
                        {c.priority && (
                          <span className="kb-flag">
                            <Icon name="flag" size={14} />
                          </span>
                        )}
                        {(c.link || c.follow || c.parent) && <Icon name="flow" size={14} />}
                        <div style={{ flex: 1 }} />
                        <Source card={c} />
                      </div>
                      <strong>{c.title}</strong>
                      {c.description && c.description !== c.title && (
                        <p>
                          {c.description.startsWith(c.title + '\n')
                            ? c.description.slice(c.title.length)
                            : c.description}
                        </p>
                      )}
                      {c.run && (
                        <div className="kb-run">
                          <Icon name="agent" size={15} />
                          <span>{c.run.label}</span>
                          <span>{c.run.status}</span>
                        </div>
                      )}
                      {!c.run?.live && (
                        <button
                          className="kb-complete"
                          title={stage === 'done' ? '重开任务' : '完成任务'}
                          aria-label={stage === 'done' ? '重开任务' : '完成任务'}
                          onClick={(e) => {
                            e.stopPropagation();
                            move(c, stage === 'done' ? 'todo' : 'done');
                          }}
                        >
                          <Icon name={stage === 'done' ? 'sync' : 'check'} size={15} />
                        </button>
                      )}
                    </article>
                  ))}
                  {!cards.length && (
                    <button
                      className="kb-empty"
                      onClick={() =>
                        stage === 'inbox' && !data.settings.enabled ? open('settings') : add(stage)
                      }
                    >
                      <Icon name={stage === 'inbox' ? 'inbox' : 'plus'} />
                      {stage === 'inbox' && !data.settings.enabled ? '连接飞书' : '添加任务'}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      {detail && (
        <dialog
          ref={dialog}
          onCancel={(e) => (busy ? e.preventDefault() : close())}
          onClick={(e) => {
            if (
              e.target === dialog.current &&
              e.clientX < dialog.current.getBoundingClientRect().left &&
              !busy
            )
              close();
          }}
        >
          <button className="kb-close" aria-label="关闭" onClick={close} disabled={busy}>
            <Icon name="close" size={20} />
          </button>
          {banner}
          <fieldset disabled={busy}>
            {detail === 'settings' ? (
              <Settings {...{ data, run, close }} />
            ) : (
              <Detail initial={detail} {...{ data, run, ctx, close }} />
            )}
          </fieldset>
        </dialog>
      )}
    </section>
  );
}
export function apply(ctx) {
  ctx.effect(() => {
    const el = document.createElement('style');
    el.textContent = css;
    document.head.appendChild(el);
    return () => el.remove();
  });
  const id = 'connect-kanban';
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id }, () => <Panel ctx={ctx} />));
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id, order: 9, label: () => 'Kanban' }, ({ size }) => (
      <Icon size={size} />
    )),
  );
}

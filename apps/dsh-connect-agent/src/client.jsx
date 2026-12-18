import { BotSetup } from './bot.jsx';
import React, { useState, useEffect, useRef } from 'react';
import css from './style.css';
import { labels, stages } from './stages.mjs';

import * as Switch from '@radix-ui/react-switch';
import {
  Inbox,
  ArrowRight,
  Users,
  ChevronLeft,
  Bot,
  ChevronDown,
  ExternalLink,
  Flag,
  Kanban,
  Plus,
  RefreshCw,
  Search,
  Workflow,
  X,
  Send,
  ListFilter,
  LayoutGrid,
  Rows3,
  Database,
  GitPullRequest,
  ChevronRight,
  ArrowLeft,
} from 'lucide-react';
import { Sharing } from './sharing.jsx';
import { BoardView, Origin } from './board.jsx';
export const inject = ['slots', 'uiWorkspace'];
const badStatus = (x) =>
  /需要授权|请重新授权|失败|断开|无法|变化|异常|拒绝|漏收|登录|未找到|没有找到/.test(x);
const icons = {
  plus: Plus,
  board: Kanban,
  agent: Bot,
  flow: Workflow,
  close: X,
  link: ExternalLink,
  sync: RefreshCw,
  flag: Flag,
  arrow: ArrowRight,
};
function Icon({ name = 'board', size = 16 }) {
  const Glyph = icons[name];
  return <Glyph size={size} strokeWidth={1.8} />;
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
function Toggle({ label, hint, value, onChange }) {
  return (
    <label className="kb-toggle">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <Switch.Root className="kb-switch" aria-label={label} checked={!!value} onCheckedChange={onChange}>
        <Switch.Thumb />
      </Switch.Root>
    </label>
  );
}
function GitHubSettings({ data, run, close }) {
  const [v, set] = useState({ issues: true, reviews: true, repos: '', ...data.github });
  const toggle = (key, label, hint) => (
    <Toggle {...{ label, hint }} value={v[key]} onChange={(x) => set({ ...v, [key]: x })} />
  );
  return (
    <>
      <h2>
        <GitPullRequest size={20} />
        GitHub
      </h2>
      <p>使用本机 gh 登录的 GitHub.com 账号。每 5 分钟读取一次，不向仓库写入内容。</p>
      {toggle('enabled', '启用 GitHub', data.github?.login && '@' + data.github.login)}
      <label>
        仓库
        <input
          placeholder="owner/repo，多个仓库用逗号分隔"
          value={v.repos}
          onChange={(e) => set({ ...v, repos: e.target.value })}
        />
      </label>
      <h3>收件箱</h3>
      <div className="kb-options">
        {toggle('issues', '指派给我的 Issue')}
        {toggle('reviews', '邀请我评审的 PR')}
      </div>
      <h3>状态联动</h3>
      <div className="kb-options">
        {toggle('complete', '同步完成与重开', 'Issue 关闭或 PR 合并时完成本地任务，重新打开时移回待办。')}
      </div>
      <small>完成操作会触发卡片已配置的联动，包括关联任务的飞书回写。未合并就关闭的 PR 不会完成任务。</small>
      {data.status.github && <small>{data.status.github}</small>}
      <footer>
        {data.github?.enabled && (
          <button onClick={() => run(() => rpc('githubSync'))}>
            <RefreshCw size={15} />
            立即同步
          </button>
        )}
        <button
          className="kb-major"
          onClick={() =>
            run(async () => {
              await rpc('githubSettings', v);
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
function Settings(props) {
  const { data } = props;
  const [page, choose] = useState(props.initial || '');
  if (page)
    return (
      <>
        <button className="kb-back" onClick={() => choose('')}>
          <ArrowLeft size={15} />
          数据源
        </button>
        {page === 'github' ? (
          <GitHubSettings {...props} />
        ) : page === 'inbox' ? (
          <PersonalSettings {...props} />
        ) : (
          <FeishuSettings {...props} />
        )}
      </>
    );
  const items = [
    [
      'feishu',
      Send,
      '飞书应用',
      '群关键词、机器人私信与共享 Agent',
      data.settings.enabled,
      data.status.message,
    ],
    [
      'inbox',
      Inbox,
      '个人收件箱',
      '飞书任务、群里 @ 我的消息和收到的私聊',
      data.inbox?.enabled,
      data.status.inbox,
    ],
    [
      'github',
      GitPullRequest,
      'GitHub',
      '指派给我的 Issue 和待评审的 PR',
      data.github?.enabled,
      data.status.github,
    ],
  ];
  return (
    <>
      <h2>
        <Database size={19} />
        数据源
      </h2>
      <p>选择收件箱来源。已授权成员的机器人私信由共享 Agent 处理。</p>
      {items.map(([id, Glyph, title, hint, enabled, state]) => (
        <button key={id} className={'kb-provider ' + id} onClick={() => choose(id)}>
          <span>
            <Glyph size={21} />
          </span>
          <div>
            <b>{title}</b>
            <small>{hint}</small>
            <small className={enabled ? (badStatus(state) ? 'warn' : 'enabled') : ''}>
              {enabled ? state || '已启用' : '未启用'}
            </small>
          </div>
          <ChevronRight size={17} />
        </button>
      ))}
    </>
  );
}
const defaults = { tasks: true, mentions: true, privateChats: true, writeTasks: true, enabled: true };
function PersonalSettings({ data, run, close, initial }) {
  const [v, set] = useState(() =>
    initial === 'inbox'
      ? { ...data.inbox, writeTasks: true }
      : data.inbox?.profile !== undefined
        ? data.inbox
        : { ...defaults, profile: data.settings.profile || '' },
  );
  const [busy, pending] = useState(false);
  const controller = useRef();
  const save = async () => {
    if (v.enabled && !(await controller.current.login())) return;
    await run(async () => {
      await rpc('inboxSettings', v);
      close();
    });
  };
  const toggle = (key, label, hint) => (
    <Toggle
      {...{ label, hint }}
      value={v[key]}
      onChange={(x) => set({ ...v, [key]: x, ...(key === 'tasks' ? { writeTasks: x } : {}) })}
    />
  );
  return (
    <>
      <h2>
        <Inbox size={19} />
        个人收件箱
      </h2>
      <fieldset disabled={busy}>
        {toggle('enabled', '启用飞书个人同步', data.inbox?.name || '使用本人的飞书账号')}
      </fieldset>
      {v.enabled && (
        <>
          <BotSetup
            {...{ rpc, controller, pending }}
            personal
            profile={v.profile}
            select={(profile) => set((old) => ({ ...old, profile, writeTasks: old.tasks }))}
            inbox={v}
          />
          <fieldset disabled={busy}>
            <div className="kb-options">
              {toggle('tasks', '指派给我的任务')}
              {toggle('mentions', '群里 @ 我的消息', '仅直接提及我')}
              {toggle('privateChats', '发给我的私聊', '排除自己和机器人发送的消息')}
            </div>
            <small>
              指派任务和群聊提及每分钟同步，私聊每 2 分钟同步。新消息只存到本地看板，不自动回复或交给共享
              Agent。
            </small>
            {v.tasks &&
              toggle(
                'writeTasks',
                '同步完成和重开',
                '移入「已完成」会勾选飞书原任务，移出会重开。多人或自定义任务需在飞书确认。',
              )}
          </fieldset>
        </>
      )}
      {data.status.inbox && <small>{data.status.inbox}</small>}
      <footer>
        {data.inbox?.enabled && (
          <button disabled={busy} onClick={() => run(() => rpc('sync'))}>
            <Icon name="sync" />
            立即同步
          </button>
        )}
        <button disabled={busy} className="kb-major" onClick={save}>
          {v.enabled ? '保存并同步' : '保存设置'}
        </button>
      </footer>
    </>
  );
}
function FeishuSettings({ data, run, close }) {
  const [v, set] = useState({ groups: [], dm: true, enabled: true, ...data.settings });
  const [connect, also] = useState(data.inbox?.profile === undefined && !data.settings.enabled);
  const [authorized, remember] = useState(null);
  const controller = useRef();
  const save = async () => {
    const inbox = connect && v.enabled ? defaults : null;
    if (inbox && authorized !== (v.profile || '') && !(await controller.current.login())) return;
    await run(async () => {
      await rpc('settings', { ...v, inbox });
      close();
    });
  };
  const [configuring, pending] = useState(false);
  const [chats, populate] = useState([]);
  const patch = (x) => set({ ...v, ...x });
  const toggle = (key, label, hint) => (
    <Toggle {...{ label, hint }} value={v[key]} onChange={(x) => patch({ [key]: x })} />
  );
  const group = (i, x) => patch({ groups: v.groups.map((g, j) => (i === j ? { ...g, ...x } : g)) });
  return (
    <>
      <h2>
        <Send size={19} />
        飞书应用
      </h2>
      {!data.inbox?.enabled && (
        <fieldset disabled={configuring}>
          <Toggle
            label="同时连接个人收件箱"
            hint="收取指派任务、群聊 @ 和私聊。看板完成或重开任务时，同步更新飞书原任务。"
            value={connect}
            onChange={(x) => also(x)}
          />
        </fieldset>
      )}
      <BotSetup
        rpc={rpc}
        controller={controller}
        inbox={connect ? defaults : null}
        onSkip={() => also(false)}
        onAuthorized={remember}
        profile={v.profile || ''}
        pending={pending}
        select={(profile) => {
          remember(null);
          populate([]);
          set({
            profile,
            groups: [],
            enabled: true,
            dm: true,
            tasks: false,
            feedback: false,
            writeTasks: false,
          });
        }}
      />
      {data.sharing?.enabled && (v.profile !== data.settings.profile || !v.dm || !v.enabled) && (
        <small>切换机器人将清空原共享授权。关闭私信会停用共享。</small>
      )}
      <fieldset disabled={configuring}>
        {toggle('enabled', '启用应用同步')}
        <h3>收件箱</h3>
        <div className="kb-options">{toggle('dm', '机器人私信', '接收发给飞书应用的私信')}</div>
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
        <div className="kb-options">{toggle('feedback', '消息回执', '机器人在原消息上加表情或回复进度')}</div>
        <p>启用后，手动操作与任务联动都会按上述授权回写。</p>
        {data.status.message && <small>{data.status.message}</small>}
      </fieldset>
      <footer>
        <button disabled={configuring} className="kb-major" onClick={save}>
          {connect && v.enabled && authorized !== v.profile ? '授权并保存' : '保存设置'}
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
      <h2>
        <Bot size={20} />
        指派 Agent
      </h2>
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
function Detail({ initial, data, run, ctx, close, inbox }) {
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
  const linked =
    s?.kind === 'task' &&
    data.inbox?.enabled &&
    data.inbox.tasks &&
    data.inbox.account === s.account &&
    data.inbox.profile === s.profile;
  const pending = data.pendingTasks?.includes(c?.id);
  const url =
    s?.kind === 'task' && !s.url
      ? 'https://applink.feishu.cn/client/todo/detail?guid=' + encodeURIComponent(s.guid)
      : s?.message && !s.dm && !s.url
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
      <h2>
        <Kanban size={19} />
        {v.id ? '任务详情' : '新建任务'}
        {v.id && <small>K-{v.id}</small>}
      </h2>
      {s && (
        <div className="kb-line">
          <Origin card={c} />
          {s.kind === 'github' && (
            <small>{{ open: '开放', closed: '已关闭', merged: '已合并' }[s.state]}</small>
          )}
          {url &&
            (s.kind === 'github'
              ? /^https:\/\/github\.com\//.test(url)
              : /^https:\/\/([\w-]+\.)*(feishu\.cn|larksuite\.com)\//i.test(url)) && (
              <a href={url} target="_blank" rel="noreferrer">
                {s.kind === 'github'
                  ? '打开 GitHub'
                  : s.kind === 'personal'
                    ? '打开原消息'
                    : s.message
                      ? '打开群聊'
                      : '打开任务'}{' '}
                ↗
              </a>
            )}
          <button onClick={() => run(() => navigator.clipboard.writeText(s.message || s.guid || s.name))}>
            复制来源 ID
          </button>
        </div>
      )}
      {s?.kind === 'task' && (
        <div className="kb-line">
          <small>
            {s.done ? '飞书已完成' : '飞书未完成'} ·{' '}
            {pending
              ? '正在同步'
              : !linked
                ? '请连接原收件箱'
                : !data.inbox.writeTasks
                  ? '当前仅收取'
                  : data.failures.some((f) => f.card === c.id)
                    ? '回写失败'
                    : '已关联原任务'}
          </small>
          {linked && !data.inbox.writeTasks && <button onClick={inbox}>开启完成同步</button>}
          {linked && data.inbox.writeTasks && c.stage === 'done' && !s.done && !pending && (
            <button onClick={() => run(() => rpc('completeTask', { id: c.id, rev: c.rev }))}>
              同步完成到飞书
            </button>
          )}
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
        placeholder="添加任务描述或执行要求…"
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
      {s?.shared && (
        <div className="kb-group">
          <b>
            飞书 · {s.name} {c.assignment && ' → ' + c.assignment}
          </b>
          {c.checks?.map((x, i) => (
            <small key={i}>
              {x.done ? '☑' : '☐'} {x.title}
            </small>
          ))}
          {c.chatId && (
            <button
              onClick={() => {
                ctx.uiWorkspace.openSession(c.chatId);
                close();
              }}
            >
              查看需求对话
            </button>
          )}
          {!changed &&
            !c.run &&
            !c.assignment &&
            c.stage !== 'done' &&
            data.sharing?.enabled &&
            s.binding === data.sharing.binding && (
              <button
                onClick={() =>
                  run(async () => {
                    await rpc('assignShared', { id: c.id, rev: c.rev });
                    close();
                  })
                }
              >
                指派给 {data.sharing.skill}（不执行）
              </button>
            )}
          {c.run?.result && (
            <details>
              <summary>验收结果</summary>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.run.result}</p>
            </details>
          )}
        </div>
      )}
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
        <small>每次进入已完成时触发，包括数据源同步的完成事件。</small>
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
    [edges, setEdges] = useState([true, true]),
    [view, changeView] = useState('board');
  const revision = useRef(),
    dialog = useRef(),
    grid = useRef(),
    ticket = useRef(0);
  useEffect(() => {
    const el = grid.current;
    if (!el || view !== 'board') return;
    const measure = () => {
      const left = el.scrollLeft < 2,
        right = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
      setEdges((prev) => (prev[0] === left && prev[1] === right ? prev : [left, right]));
    };
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    el.addEventListener('scroll', measure);
    measure();
    return () => {
      resize.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [view, collapsed, data.cards, search, filter]);
  const slide = (sign) =>
    grid.current?.scrollBy({
      left: sign * ((grid.current.querySelector('.kb-col:not(.mini)')?.offsetWidth || 310) + 16),
      behavior: 'smooth',
    });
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
        [
          c.title,
          c.description,
          ...(c.checks || []).map((x) => x.title),
          c.assignment,
          c.run?.label,
          c.run?.cwd,
          c.source?.name,
          'K-' + c.id,
        ]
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
          <span className="kb-count" title="当前筛选下的完成进度">
            <svg width="15" height="15" viewBox="0 0 20 20">
              <circle cx="10" cy="10" r="8" fill="none" stroke="var(--line)" strokeWidth="3" />
              <circle
                cx="10"
                cy="10"
                r="8"
                fill="none"
                stroke="var(--blue)"
                strokeWidth="3"
                pathLength="100"
                strokeDasharray={
                  (100 * shown.filter((c) => c.stage === 'done').length) / (shown.length || 1) + ' 100'
                }
                transform="rotate(-90 10 10)"
              />
            </svg>
            {shown.filter((c) => c.stage === 'done').length} / {shown.length} 已完成
          </span>
        </div>
        <button className="kb-connect" onClick={() => open('sharing')}>
          <Users size={16} />
          共享 Agent{data.sharing?.enabled && <i className="on" />}
        </button>
        <button className="kb-connect" onClick={() => open('settings')}>
          <Database size={16} />
          数据源
          {(data.settings.enabled || data.inbox?.enabled || data.github?.enabled) && (
            <i className={Object.values(data.status).some(badStatus) ? 'warn' : 'on'} />
          )}
        </button>
        <button className="kb-major" onClick={() => add('todo')}>
          <Plus size={16} />
          新建任务
        </button>
      </header>
      <nav>
        <div className="kb-segments">
          <button aria-pressed={view === 'board'} onClick={() => changeView('board')}>
            <LayoutGrid size={15} />
            看板
          </button>
          <button aria-pressed={view === 'list'} onClick={() => changeView('list')}>
            <Rows3 size={15} />
            列表
          </button>
        </div>
        <div className="kb-search">
          <Search size={16} />
          <input
            aria-label="搜索任务"
            placeholder="搜索任务、Agent 或工作区"
            value={search}
            onChange={(e) => query(e.target.value)}
          />
          {search && (
            <button aria-label="清空" onClick={() => query('')}>
              <X size={14} />
            </button>
          )}
        </div>
        <label className="kb-filter">
          <ListFilter size={16} />
          <select aria-label="筛选来源" value={filter} onChange={(e) => source(e.target.value)}>
            <option value="">全部来源</option>
            <option value="message">飞书应用</option>
            <option value="personal">个人消息</option>
            <option value="task">飞书任务</option>
            <option value="github">GitHub</option>
            <option value="local">本地任务</option>
          </select>
          <ChevronDown size={14} />
        </label>
        {view === 'board' && shown.length > 0 && !(edges[0] && edges[1]) && (
          <div className="kb-arrows">
            <button aria-label="向左滚动" disabled={edges[0]} onClick={() => slide(-1)}>
              <ChevronLeft size={16} />
            </button>
            <button aria-label="向右滚动" disabled={edges[1]} onClick={() => slide(1)}>
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </nav>
      {!detail && banner}
      {data.inbox?.enabled && data.inbox.tasks && !data.inbox.writeTasks && (
        <div className="kb-line">
          <small>飞书任务仅收取，完成卡片不会勾选原任务。</small>
          <button onClick={() => open('inbox')}>开启完成同步</button>
        </div>
      )}
      {data.failures.length > 0 && (
        <details>
          <summary>有 {data.failures.length} 条飞书回写需要处理</summary>
          <div className="kb-folders">
            {data.failures.map((f) => (
              <div className="kb-error" key={f.id}>
                K-{f.card} · {f.error}
                <button
                  disabled={f.kind === 'task' ? !data.inbox?.enabled : !data.settings.enabled}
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
      {(search || filter) && !shown.length ? (
        <div className="kb-none">
          <Search size={24} />
          没有匹配的任务
          <button
            onClick={() => {
              query('');
              source('');
            }}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <BoardView
          {...{ shown, view, grid, collapsed, fold, move, open, add, busy }}
          connected={data.settings.enabled || data.inbox?.enabled || data.github?.enabled}
        />
      )}
      {detail && (
        <dialog
          ref={dialog}
          className={detail === 'sharing' ? 'kb-share' : ''}
          aria-label={
            detail === 'sharing'
              ? '共享 Agent'
              : ['settings', 'feishu', 'inbox'].includes(detail)
                ? '数据源'
                : '任务'
          }
          onCancel={(e) => (busy ? e.preventDefault() : close())}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (
              e.target === e.currentTarget &&
              !busy &&
              (e.clientX < rect.left ||
                e.clientX > rect.right ||
                e.clientY < rect.top ||
                e.clientY > rect.bottom)
            )
              close();
          }}
        >
          <button className="kb-close" aria-label="关闭" onClick={close} disabled={busy}>
            <Icon name="close" size={20} />
          </button>
          {banner}
          <fieldset disabled={busy}>
            {detail === 'sharing' ? (
              <Sharing {...{ data, rpc, run, close, Toggle }} settings={() => open('feishu')} />
            ) : ['settings', 'feishu', 'inbox'].includes(detail) ? (
              <Settings initial={detail === 'settings' ? '' : detail} {...{ data, run, close }} />
            ) : (
              <Detail inbox={() => open('inbox')} initial={detail} {...{ data, run, ctx, close }} />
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

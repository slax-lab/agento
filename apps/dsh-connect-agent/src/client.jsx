import { TaskList } from './tasklist.jsx';
import { Automation } from './schedules.jsx';
import { registerUpdates } from './updates.jsx';
import { agentProfile, projectOptions } from '@agento/core/agent-profiles';
import { eligible, sources, sourceOf } from './rule-sources.mjs';
import { AgentDevice, Projects } from './workspace.jsx';
import { Handoff, SourceContext } from './context.jsx';
import { sharedSource, monitoring, botReplies, canReplyToBot } from './permissions.mjs';
import { SessionTasks } from './session-tasks.jsx';
import { openTaskChat, matchesSource, matchesSearch, mergeSaved } from './visibility.mjs';
import { linkedTask, canFollow } from './links.mjs';
import { Suggestions, Continue, Analysis } from './recommend.jsx';
import { BotSetup } from './bot.jsx';
import React, { useState, useEffect, useRef } from 'react';
import css from './style.css';
import { labels, stages } from './stages.mjs';

import * as Switch from '@radix-ui/react-switch';
import {
  Inbox,
  ArrowRight,
  Check,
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
  MessagesSquare,
  LayoutGrid,
  Rows3,
  Database,
  GitPullRequest,
  ChevronRight,
  ArrowLeft,
} from 'lucide-react';
import { ExternalAccess, Sharing } from './sharing.jsx';
import { BoardView, ChatLinks, Origin } from './board.jsx';
export const inject = ['slots', 'uiWorkspace', 'sessions', 'sidebarRight', 'sidebarRightTabs'];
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
async function rpc(action, input = {}, route = 'connect-kanban', signal) {
  const r = await fetch('/api/' + route, {
    method: 'POST',
    signal,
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
  const shares = (data.shares || []).filter((x) => x.config.account || x.bot.dm);
  const entry =
    page === 'share:new' ? { id: 'new', bot: {}, config: {} } : shares.find((x) => page === 'share:' + x.id);
  useEffect(() => {
    document.querySelector('.kb dialog[open]')?.scrollTo(0, 0);
  }, [page]);
  if (page)
    return (
      <>
        <button className="kb-back" onClick={() => choose('')}>
          <ArrowLeft size={15} />
          数据源
        </button>
        {page === 'github' ? (
          <GitHubSettings {...props} />
        ) : ['inbox', 'replies', 'comments', 'enableSync'].includes(page) ? (
          <PersonalSettings {...props} initial={page} />
        ) : page === 'models' ? (
          <>
            <h2 className="kb-api-page"><Bot size={19} />模型名称与权限</h2>
            <ExternalAccess rpc={rpc} run={props.run} shareId={shares.find((s) => s.config.enabled)?.id ?? ''} open />
          </>
        ) : page.startsWith('share:') ? (
          entry ? (
            <Sharing
              {...props}
              {...{ rpc, Toggle, entry }}
              close={props.initial?.startsWith('share:') ? props.close : () => choose('')}
            />
          ) : (
            <p>此共享 Agent 已移除。</p>
          )
        ) : (
          <FeishuSettings {...props} initial={page} />
        )}
      </>
    );
  const items = [
    [
      'feishu',
      Send,
      '飞书群监控',
      '将指定群中命中关键词的消息收进看板',
      monitoring(data.settings),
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

      <div className="kb-source-list">
        {items.map(([id, Glyph, title, hint, enabled, state]) => (
          <button key={id} className={'kb-provider ' + id} onClick={() => choose(id)}>
            <span>
              <Glyph size={21} />
            </span>
            <div>
              <div className="kb-source-heading">
                <b>{title}</b>
                <small className={enabled ? (badStatus(state) ? 'warn' : 'enabled') : ''}>
                  {enabled ? state || '已启用' : '未启用'}
                </small>
              </div>
              <small>{hint}</small>
            </div>
            <ChevronRight size={17} />
          </button>
        ))}
      </div>
      <div className="kb-source-heading kb-share-heading">
        <b>共享 Agent</b>
        {shares.length > 0 && (
          <button onClick={() => choose('models')}>模型名称与权限<ChevronRight size={15} /></button>
        )}
        <button onClick={() => choose('share:new')} aria-label="添加共享 Agent">
          <Plus size={15} />
          添加
        </button>
      </div>
      {shares.length ? (
        <div className="kb-source-list">
          {shares.map(({ id, config, bot }) => {
            const state = data.botStatus?.[id];
            return (
              <button key={id} className="kb-provider sharing" onClick={() => choose('share:' + id)}>
                <span>
                  <Bot size={21} />
                </span>
                <div>
                  <div className="kb-source-heading">
                    <b>{config.name || bot.botName || bot.profile || '默认机器人'}</b>
                    <small className={config.enabled ? (badStatus(state?.message) ? 'warn' : 'enabled') : ''}>
                      {config.enabled ? state?.message || '已启用' : bot.dm ? '仅收私信' : '已停用'}
                    </small>
                  </div>
                  <small>
                    {[bot.profile || '默认机器人', config.label, config.model].filter(Boolean).join(' · ')}
                  </small>
                  {state?.feedback && <small className="warn">{state.feedback}</small>}
                  {badStatus(state?.sharing) && <small className="warn">{state.sharing}</small>}
                </div>
                <ChevronRight size={17} />
              </button>
            );
          })}
        </div>
      ) : (
        <small>为不同的飞书机器人分别配置设备、模型和成员权限。</small>
      )}
      <h3>插件管理</h3>
      <Toggle label="在插件页显示批量更新" value={data.batchUpdate !== false}
        onChange={enabled => props.run(async () => {
          await rpc('batchUpdate',{enabled});
          window.dispatchEvent(new Event('toagent-updates'));
        })}/>
    </>
  );
}
const defaults = {
  tasks: true,
  readComments: true,
  mentions: true,
  privateChats: true,
  writeTasks: true,
  taskLists: true,
  replyDone: false,
  enabled: true,
};
function PersonalSettings({ data, run, close, initial }) {
  const [v, set] = useState(() =>
    initial === 'replies'
      ? { ...data.inbox, enabled: true, replyDone: true }
      : initial === 'comments'
        ? { ...data.inbox, enabled: true, tasks: true, readComments: true }
        : initial === 'enableSync'
          ? { ...defaults, ...data.inbox, enabled: true, tasks: true, writeTasks: true, taskLists:true }
          : data.inbox?.profile !== undefined
            ? data.inbox
            : { ...defaults, profile: data.settings.profile || '' },
  );
  const [busy, pending] = useState(false);
  const [list, selectList] = useState('');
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
            <small>指派任务和群聊提及每分钟同步，私聊每 2 分钟同步。收录消息不会触发 Agent。</small>
            {(v.mentions || v.privateChats) &&
              toggle('replyDone', '完成时以本人身份回复原消息', '单张卡片开启关联后，完成时回复原消息。')}
            {v.tasks &&
              toggle(
                'writeTasks',
                '同步完成和重开',
                '移入「已完成」会勾选飞书原任务，移出会重开。多人或自定义任务需在飞书确认。',
              )}
            {v.tasks &&
              v.writeTasks &&
              toggle(
                'taskLists',
                '按清单映射看板状态',
                '读取飞书任务清单和自定义字段，把看板阶段对应到清单里的状态字段。保存时申请所需权限。',
              )}
            {v.tasks && v.writeTasks && v.taskLists && (
              data.inbox?.enabled && data.inbox.writeTasks && data.inbox.profile === v.profile ? (
                <div className="kb-tasklist">
                  <strong>按清单设置状态映射</strong>
                  <TaskList rpc={rpc} account={data.inbox.account} value={list} onChange={selectList} browse />
                  {list && <TaskList key={list} rpc={rpc} value={list} account={data.inbox.account} configure />}
                </div>
              ) : (
                <small>先点「保存并同步」启用个人收件箱并完成授权，再打开此页选择清单和状态映射。</small>
              )
            )}
            {v.tasks && (
              <div className="kb-options">
                {toggle('readComments', '同步任务评论', '读取飞书任务的讨论，指派时可以选择是否附带。')}
                {v.readComments &&
                  toggle('writeComments', '允许发布阶段评论', '使用你的飞书身份。需在每张任务卡上单独启用。')}
              </div>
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
function FeishuSettings({ data, run, close, initial }) {
  const cfg = data.settings;
  const dm = initial === 'bot' || initial === 'botReply';
  const otherActive = dm ? monitoring(cfg) : cfg.enabled && cfg.dm;
  const replies = botReplies(cfg, dm);
  const [v, set] = useState({
    profile: cfg.profile || '',
    groups: cfg.groups || [],
    enabled: dm || initial === 'groupReply' || monitoring(cfg),
    replyDone: initial.endsWith('Reply') || (replies.replyDone ?? true),
    feedback: !!replies.feedback,
  });
  const save = () =>
    run(async () => {
      await rpc('settings', { ...v, source: dm ? 'dm' : 'groups' });
      close();
    });
  const [configuring, pending] = useState(false);
  const [chats, populate] = useState([]);
  const patch = (x) => set({ ...v, ...x });
  const toggle = (key, label, hint) => (
    <Toggle {...{ label, hint }} value={v[key]} onChange={(x) => patch({ [key]: x })} />
  );
  const group = (i, x) => patch({ groups: v.groups.map((g, j) => (i === j ? { ...g, ...x } : g)) });
  return (
    <>
      {initial !== 'bot' && (
        <h2>
          <Send size={19} />
          {dm ? '共享机器人' : '飞书群监控'}
        </h2>
      )}
      <fieldset disabled={configuring}>
        {toggle(
          'enabled',
          dm ? '接收机器人消息' : '启用群监控',
          dm
            ? '开启后可配置共享 Agent。未开启共享时，私信将进入收件箱。'
            : '仅收取所选群里命中关键词的消息。',
        )}
      </fieldset>
      {dm && data.sharing?.enabled && (!v.enabled || v.profile !== cfg.profile) && (
        <small>关闭机器人消息会停用共享。切换机器人将清空原共享授权。</small>
      )}
      {v.enabled && (
        <>
          <BotSetup
            locked={otherActive && (cfg.botName || cfg.profile || 'CLI 默认配置')}
            features={{ dm, replyDone: v.replyDone, feedback: v.feedback }}
            rpc={rpc}
            profile={v.profile}
            pending={pending}
            select={(profile) => {
              populate([]);
              patch({ profile, groups: profile === cfg.profile ? cfg.groups || [] : [] });
            }}
          />
          <fieldset disabled={configuring}>
            {!dm && (
              <>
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
              </>
            )}
            <h3>回写授权</h3>
            <div className="kb-options">
              {toggle('replyDone', '完成时由机器人回复原消息', '仅回复已开启来源对话关联的卡片。')}
              {toggle('feedback', '同步其他进度', '仅在已关联的来源对话回复进度')}
            </div>
            <p>{dm ? '共享 Agent 的群内任务完成时也会按授权回写卡片。' : '仅对群关键词收录的任务生效。'}</p>
            {cfg.enabled && data.status.message && <small>{data.status.message}</small>}
          </fieldset>
        </>
      )}
      <footer>
        <button disabled={configuring} className="kb-major" onClick={save}>
          {initial === 'bot' && v.enabled ? '保存并配置共享' : '保存设置'}
        </button>
      </footer>
    </>
  );
}
function Assignment({ ctx, c, run, close }) {
  const [useExisting, toggle] = useState(!!c.target?.sessionId);
  const [options, change] = useState({ supplement: '', includeComments: true });
  const handoff = <Handoff {...{ c, options, change, Toggle }} />;
  if (useExisting && c.target?.sessionId)
    return (
      <Continue
        item={c.target}
        handoff={handoff}
        send={() =>
          run(async () => {
            await rpc('launch', { id: c.id, rev: c.rev, sessionId: c.target.sessionId, ...options });
            close();
          })
        }
        other={() => toggle(false)}
      />
    );
  return <NewAssignment {...{ ctx, c, run, close, handoff, options }} />;
}
function Rules({ data, ctx, run, close, request, peer, editing:adding, edit:add }) {
  const rpc=request;
  const [preview, setPreview] = useState();
  const result = preview?.revision === data.revision ? preview : null;
  const moveRule = (id,direction)=>run(()=>rpc('moveRule',{id,direction,revision:data.revision}));
  if (adding)
    return <NewAssignment ctx={ctx} c={{target:adding.id?adding:undefined}} initial={adding.id?adding:undefined} request={rpc} peer={peer} data={data} mode={adding.id?'editRule':'addRule'} run={run} close={close} />;
  return (
    <>

      {data.rules?.map((r,index) => (
        <div className="kb-group" key={r.id}>
          <div className="kb-line">
            <span className="kb-trigger">任务匹配</span><span>优先级 {index+1}{result?.matched.includes(r.id)?result.candidates.includes(r.id)?result.candidates.length>1?' · 语义候选':' · 将选用':' · 命中但未选用':''}</span>
            <button onClick={()=>add({...r,revision:data.revision})}>编辑</button>
            <button disabled={!index} onClick={()=>moveRule(r.id,-1)}>上移</button>
            <button disabled={index===data.rules.length-1} onClick={()=>moveRule(r.id,1)}>下移</button>
          </div>
          <Toggle
            label={[sources[r.kind], r.keyword && '包含「' + r.keyword + '」'].filter(Boolean).join(' · ')}
            hint={[r.scope, r.label, r.model, r.cwd].filter(Boolean).join(' · ')}
            value={r.enabled}
            onChange={(enabled) => run(() => rpc('toggleRule', { id: r.id, enabled }))}
          />
          <details>
            <summary>执行设置</summary>
            <p>
              {r.supplement || '按任务内容执行'} · {r.reply ? '按授权回写飞书' : '不额外回写'}
              {r.includeComments ? ' · 附带评论' : ''}
              {[r.semantic&&'语义分派',r.worktree&&'独立工作树',r.summarize&&'摘要草稿',r.minutes&&r.minutes+' 分钟超时',r.retries&&'派发前重试 '+r.retries+' 次'].filter(Boolean).map(v=>' · '+v)}
            </p>
            {r.additionalDirs?.map((path) => (
              <small key={path}>{path}</small>
            ))}
            <button onClick={() => run(() => rpc('removeRule', { id: r.id }))}>删除规则</button>
          </details>
        </div>
      ))}
      {!!data.rules?.length&&<details className="kb-rule-options"><summary>任务匹配顺序、并发与试算</summary>
      <p>新任务优先命中第一条规则。语义分派只会从同时匹配并已开启语义分派的规则中选择。结果由你验收。</p>
      <label>同时执行<select value={data.concurrency||1} onChange={e=>run(()=>rpc('setConcurrency',{value:Number(e.target.value)}))}>{[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n} 个任务</option>)}</select></label>
      {!peer && !!data.rules?.length && <label>试算规则
        <select value={result?.id||''} onChange={e=>{
          const card=data.cards.find(c=>c.id===Number(e.target.value));
          if(!card)return setPreview(null);
          run(async()=>setPreview(await rpc('previewRules',{id:card.id,rev:card.rev})));
        }}>
          <option value="">选择任务预览匹配结果，不执行</option>
          {data.cards.filter(c=>['inbox','todo'].includes(c.stage)).map(c=><option key={c.id} value={c.id}>K-{c.id} · {c.title}</option>)}
        </select>
        {result && <small>{result.linked?'任务已绑定或在队列中，仅供参考 · ':''}{result.matched.length?'命中 '+result.matched.length+' 条，'+(result.candidates.length>1?'按语义选择':'使用首条'):'无可用规则'}</small>}
      </label>}
      </details>}
    </>
  );
}
const localRequest=rpc;
function NewAssignment({ ctx, c, run, close, handoff, options, mode, data,initial,request,peer }) {
  const rpc=request||localRequest;
  const rule = mode === 'addRule'||mode==='editRule';
  const [kind, setKind] = useState(rule ? initial?.kind||'local' : sourceOf(c.source));
  const [keyword, setKeyword] = useState(initial?.keyword||''),
    [scope, setScope] = useState(initial?.scope||'');
  const [extra, change] = useState(initial || { supplement: '', includeComments: false, reply: false });
  const github = ['issue', 'pr'].includes(kind);
  const choices =
    rule && kind !== 'local'
      ? [
          ...new Set(
            github
              ? (data.github.repos || '').split(', ').filter(Boolean)
              : data.cards
                  .filter((item) => sourceOf(item.source) === kind)
                  .map((item) => item.source.creator || item.source.sender)
                  .filter(Boolean),
          ),
        ]
      : [];
  const [info, load] = useState(),
    [devices, list] = useState([]),
    [target, pick] = useState(c.target?.deviceId || ''),
    [project, choose] = useState(c.target?.deviceId ? c.target.cwd : c.target?.workspaceId || ''),
    [model, select] = useState(initial?.model?'saved':''),
    [models, setModels] = useState([]),
    [supportsProjects, setSupportsProjects] = useState(),
    [additionalDirs, setDirs] = useState(initial?.additionalDirs||[]),
    [error, fail] = useState('');
  const device = devices.find((d) => d.id === target);
  const canWorktree = !target || !!agentProfile(device).checkout;
  const projects = projectOptions(device || {}, {multiProject:supportsProjects});
  const current = target ? models : info?.models || [];
  useEffect(() => {
    let valid = true;
    rpc('catalog')
      .then(async (data) => {
        if (!valid) return;
        load(data);
        if (c.target?.sessionId && !c.target.deviceId)
          choose(data.projects.find((w) => w.path === c.target.cwd)?.id || '');
        if (data.remote) {
          const result = peer ? await rpc('targets') : await remote('targets');
          if (valid) list(result.devices);
        }
      })
      .catch((e) => {
        if (valid) fail(e.message);
      });
    return () => {
      valid = false;
    };
  }, [c.target?.sessionId, c.target?.deviceId, c.target?.cwd, rpc, peer]);
  useEffect(() => {
    let valid = true;
    if (target)
      (peer ? rpc('options',{deviceId:target}) : remote('tools', { action: 'options', deviceId: target }))
        .then((data) => {
          if (valid) {
            setModels(data.models || []);
            setSupportsProjects(data.multiProject);
          }
        })
        .catch((e) => {
          if (valid) fail(e.message);
        });
    return () => {
      valid = false;
    };
  }, [target, peer, rpc]);
  const [preset, setPreset] = useState(initial?.preset||'');
  const dirs =
    device && info
      ? [...new Set([...device.projects, ...(device.local ? info.projects.map((w) => w.path) : [])])].map(
          (path) => ({ id: path, path }),
        )
      : target
        ? []
        : info?.projects || [];
  async function launch() {
    const m = model==='saved'?initial:current[Number(model)];
    const label = device?.label || info.presets.find((p) => p.id === preset)?.name || 'DSH';
    const result = await rpc(mode || 'launch', {
      ...(mode ? { ...extra, kind, keyword, scope } : options),
      id: initial?.id??c.id,
      revision:initial?.revision,
      rev: c.rev,
      label,
      deviceId: target,
      workspaceId: project,
      cwd: target ? project : dirs.find((d) => d.id === project)?.path,
      additionalDirs,
      preset,
      model: model==='saved'?initial.model:model ? m.id : '',
      provider: model ? m.provider : '',
    });
    if (mode) return close();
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
      {!rule&&<h2>
        <Bot size={20} />
        {mode ? '单次自动处理' : '指派 Agent'}
      </h2>}
      {rule ? (
        <div className="kb-group">
          <label>
            任务来源
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setScope('');
                change({ ...extra, reply: false, includeComments: false });
              }}
            >
              {Object.entries(sources).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {kind !== 'local' && (
            <label>
              {github ? '指定仓库' : kind === 'task' ? '可信创建人' : '可信发送人'}
              <input
                list="kb-rule-scopes"
                value={scope}
                placeholder={github ? 'owner/repo' : '选择已有来源或填写飞书用户 ID'}
                onChange={(e) => setScope(e.target.value)}
              />
              <datalist id="kb-rule-scopes">
                {choices.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            </label>
          )}
          <label>
            标题或描述包含
            <input
              value={keyword}
              maxLength={180}
              placeholder="可选，留空匹配以上范围内的所有新任务"
              onChange={(e) => setKeyword(e.target.value)}
            />
          </label>
        </div>
      ) : (
        <p>
          K-{c.id} · {c.title}
        </p>
      )}
      <AgentDevice
        native
        devices={devices}
        value={target}
        missing={c.target?.label}
        change={(id) => {
          pick(id);
          change({...extra,worktree:false});
          choose('');
          setDirs([]);
          select('');
          setModels([]);
          setSupportsProjects(undefined);
          fail('');
        }}
      />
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
      {device && (peer ? projects.browse && !device.local : device.local || projects.browse) ? (
        <Projects
          key={target}
          device={{ ...device, projects: dirs.map((d) => d.path) }}
          {...{ ctx, rpc }}
          multiple={info?.multiProject && projects.multi}
          paths={project ? [project, ...additionalDirs] : []}
          change={([cwd = '', ...dirs]) => {
            choose(cwd);
            setDirs(dirs);
          }}
        />
      ) : (
        <label>
          工作区
          <select
            value={project}
            onChange={(e) => {
              choose(e.target.value);
              setDirs([]);
            }}
          >
            <option disabled value="">
              请选择工作区
            </option>
            {project && !dirs.some((d) => d.id === project) && <option value={project}>{project}</option>}
            {dirs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title ? d.title + ' · ' : ''}{d.path}
              </option>
            ))}
          </select>
        </label>
      )}
      {!peer && !target && info?.nativeRoots && dirs.some((d) => d.id === project) && (
        <Projects
          key={project}
          fixed
          device={{
            id: 'dsh',
            label: 'DSH · 本机',
            online: true,
            local: true,
            projects: dirs.map((d) => d.path),
          }}
          {...{ ctx, rpc }}
          multiple
          paths={[dirs.find((d) => d.id === project).path, ...additionalDirs]}
          change={([, ...extra]) => setDirs(extra)}
        />
      )}
      <label>
        模型
        <select value={model} onChange={(e) => select(e.target.value)}>
          <option value="">跟随 Agent 默认模型</option>
          {initial?.model && target===initial.deviceId && <option value="saved">{initial.model} · 原配置</option>}
          {current.map((m, i) => (
            <option key={i} value={String(i)}>
              {[m.group || m.provider, m.name || m.id].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      </label>
      {error && <p>{error}</p>}
      {mode ? (
        <>
          <label className="kb-instructions">
            补充执行要求
            <textarea
              rows={3}
              maxLength={6000}
              value={extra.supplement}
              onChange={(e) => change({ ...extra, supplement: e.target.value })}
              placeholder="例如，复现问题、修复并附上测试结果"
            />
          </label>
          {kind === 'task' && (
            <Toggle
              label="附带已同步的任务评论"
              value={extra.includeComments}
              onChange={(includeComments) => change({ ...extra, includeComments })}
            />
          )}
          {['task', 'dm', 'mention', 'group'].includes(kind) && (
            <Toggle
              label={kind === 'task' ? '发送飞书阶段评论' : '关联飞书原消息'}
              hint={
                kind === 'task'
                  ? '需要数据源的评论授权。'
                  : kind === 'group'
                    ? '按群监控授权回复进度与验收状态。'
                    : '仅在你验收完成后按授权回复。'
              }
              value={extra.reply}
              onChange={(reply) => change({ ...extra, reply })}
            />
          )}
          {rule&&<Toggle label="语义分派" hint="由 DSH 默认模型根据任务内容在已授权的匹配目标中选择。" value={!!extra.semantic} onChange={semantic=>change({...extra,semantic})}/>}
          {canWorktree && <Toggle label="独立工作树" hint="仅使用新建的 Git 工作树。创建失败时停止派发，工作树保留供验收。" value={!!extra.worktree} onChange={worktree=>change({...extra,worktree})}/>}
          <Toggle label="生成回复摘要" hint="用 DSH 默认模型为提交人起草回复，由你确认。" value={!!extra.summarize} onChange={summarize=>change({...extra,summarize})}/>
          {extra.summarize&&<label>回复要求<input maxLength={500} value={extra.replyStyle||''} placeholder="例如，列出修复结果和验收步骤" onChange={e=>change({...extra,replyStyle:e.target.value})}/></label>}
          <label>派发前失败重试<select value={extra.retries||0} onChange={e=>change({...extra,retries:Number(e.target.value)})}>{[0,1,2,3,4,5].map(n=><option key={n} value={n}>{n?n+' 次':'不重试'}</option>)}</select></label>
          <label>执行超时<select value={extra.minutes||0} onChange={e=>change({...extra,minutes:Number(e.target.value)})}>{[0,5,15,30,60,120,240,480,1440].map(n=><option key={n} value={n}>{n?n+' 分钟后请求停止':'不限时'}</option>)}</select></label>
          <p>
            将使用所选 Agent
            的权限在此工作区新建对话。请只处理可信任务。执行结果留在看板，已有的来源关联继续生效。
          </p>
        </>
      ) : (
        handoff
      )}
      <footer>
        <button
          className="kb-major"
          disabled={
            (rule && kind !== 'local' && !scope.trim()) ||
            !project ||
            !info ||
            c.run?.live ||
            (target ? !device?.online || device.reconnecting : !dirs.some((d) => d.id === project))
          }
          onClick={() => run(launch)}
        >
          {initial?'保存修改':rule ? '启用规则' : mode ? '加入自动处理队列' : '创建对话并执行'} <Icon name="arrow" />
        </button>
      </footer>
    </>
  );
}
function Detail({ initial, data, run, ctx, close, openChat, saved, settings: openSettings }) {
  const [v, set] = useState(initial),
    [logs, update] = useState([]),
    [assign, show] = useState(false);
  const settings = (page) => openSettings(page, v);
  const flow = useRef();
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
  if (assign === 'auto' && c) return <NewAssignment mode="queueOne" {...{ ctx, c, data, run, close }} />;
  if (assign && c) return <Assignment ctx={ctx} c={c} run={run} close={close} />;
  const s = c?.source;
  const task = linkedTask(c);
  const linked =
    task &&
    data.inbox?.enabled &&
    data.inbox.tasks &&
    data.inbox.account === task.account &&
    data.inbox.profile === task.profile;
  const pending = data.pendingTasks?.includes(c?.id);
  const canCreate = data.inbox?.enabled && data.inbox.tasks && data.inbox.writeTasks;
  const listPicker=(value,onChange)=>(
    <>
      <TaskList {...{rpc,value,onChange}} account={data.inbox.account} authorize={()=>settings('enableSync')} />
      {value&&<TaskList key={value} rpc={rpc} value={value} account={data.inbox.account} configure authorize={()=>settings('enableSync')} />}
    </>
  );
  const selected = data.shares?.find((x) => x.id === (s?.shareId || ''));
  const bot = selected?.bot || (!s?.shareId && data.settings);
  const sharing = selected?.config;
  const canWatch = canFollow(s, data.inbox, bot);
  const watchLabel = s?.kind === 'task' ? '原任务创建人' : '原消息发送人';
  const personal = s?.kind === 'personal';
  const cfg = personal ? data.inbox : bot;
  const canReply =
    cfg?.enabled &&
    cfg.account === s?.account &&
    cfg.profile === s?.profile &&
    (personal
      ? cfg.replyDone && (s.dm ? cfg.privateChats : cfg.mentions)
      : s && canReplyToBot(cfg, s, 'done')) &&
    (!s?.shared || sharedSource(sharing, s));
  const receipt = data.replies?.find((x) => x.card === c?.id)?.status;

  const url =
    s?.kind === 'task' && !s.url
      ? 'https://applink.feishu.cn/client/todo/detail?guid=' + encodeURIComponent(s.guid)
      : s?.message && !s.dm && !s.url
        ? 'https://applink.feishu.cn/client/chat/open?openChatId=' + encodeURIComponent(s.chat)
        : s?.url;
  const invalid =
    !v.title.trim() ||
    changed ||
    (v.createFeishu && (!canCreate || (v.watch && !canWatch))) ||
    !!(v.follow?.trim() && v.followFeishu && (!canCreate || (v.followFeishu.watch && !canWatch)));
  const save = (start) =>
    run(async () => {
      const result = await rpc('edit', { ...v, returnCard: true });
      // A host still on the previous version returns only the ID.
      const card = typeof result === 'number' ? { ...v, id: result } : result;
      saved(card, !v.id, typeof result !== 'number');
      if (start) {
        set(card);
        show(start);
      } else close();
    });
  return (
    <>
      <Analysis
        rpc={rpc}
        v={v}
        patch={patch}
        disabled={c?.run?.live || changed}
        openFlow={() => {
          flow.current.open = true;
        }}
      >
        <h2>
          <Kanban size={19} />
          {v.id ? '任务详情' : '新建任务'}
          {v.id && <small>K-{v.id}</small>}
        </h2>
      </Analysis>
      <ChatLinks c={c} openChat={openChat} />
      {s && (
        <div className="kb-line">
          <Origin card={c} />
          {s.kind === 'github' && (
            <small>{{ open: '开放', closed: '已关闭', merged: '已合并' }[s.state]}</small>
          )}
          {s.kind !== 'task' &&
            url &&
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
      {!c?.source?.shared && <label>前置任务
        <select disabled={!!c?.run?.live} value={v.dependency||''} onChange={e=>patch({dependency:Number(e.target.value)||null})}>
          <option value="">无需等待</option>
          {data.cards.filter(item=>item.id!==v.id).map(item=>
            <option key={item.id} value={item.id}>K-{item.id} · {item.title}{item.stage==='done'?' · 已完成':''}</option>)}
        </select>
        {!!v.dependency&&<small>前置任务完成后才可派发。排队期间不占执行名额。</small>}
      </label>}
      {task && (
        <SourceContext
          task={task}
          description={v.description}
          readComments={linked && data.inbox.readComments}
          enable={() => settings('comments')}
          refresh={
            linked && !changed
              ? () =>
                  run(async () => {
                    const next = await rpc('refreshTask', { id: c.id, rev: c.rev });
                    set({
                      ...v,
                      rev: next.rev,
                      source: next.source,
                      feishuTask: next.feishuTask,
                      stage: v.stage === c.stage ? next.stage : v.stage,
                      title: v.title === c.title ? next.title : v.title,
                      description: v.description === c.description ? next.description : v.description,
                    });
                  })
              : null
          }
        />
      )}
      <details className="kb-links" open>
        <summary>
          <Send size={15} /> 飞书联动
          <small>{task ? '已关联任务' : c?.creation ? (data.creating?.includes(c.id) ? '创建中' : '需核对')
            : v.createFeishu ? '保存时创建' : v.replySource ? '已关联消息' : '未关联'}</small>
        </summary>
        {s?.message && (
          <div>
            {canReply ? (
              <Toggle
                label="关联来源对话"
                value={!!v.replySource}
                onChange={(replySource) => patch({ replySource })}
                hint={
                  v.replySource
                    ? (personal ? '本人' : '机器人') + ' · 验收完成后回复原消息'
                    : '仅保留来源，不发送进度或完成消息'
                }
              />
            ) : (
              <button
                onClick={() =>
                  settings(
                    personal
                      ? 'replies'
                      : s.shared
                        ? 'share:' + (s.shareId || '')
                        : s.dm
                          ? 'botReply'
                          : 'groupReply',
                  )
                }
              >
                设置来源对话回复 ↗
              </button>
            )}
            {canReply && v.replySource && !s.shared && v.stage !== 'done' && (
              <label>
                验收通过后回复
                <textarea
                  rows={3}
                  maxLength={1500}
                  placeholder="这项任务已完成。"
                  value={v.completionReply || ''}
                  onChange={(e) => patch({ completionReply: e.target.value })}
                />
                {c.run?.automatic && c.run.result && !v.completionReply && (
                  <button onClick={() => patch({ completionReply: (c.run.draft||c.run.result).slice(0, 1500) })}>
                    填入 Agent 答复供审核（最多 1500 字）
                  </button>
                )}
              </label>
            )}
            {receipt && (
              <small>
                {receipt === 'sent' && c.stage === 'done'
                  ? '已回复'
                  : receipt === 'waiting' || receipt === 'sending'
                    ? '正在回复'
                    : receipt === 'error' || receipt === 'check'
                      ? '请在看板核对回执'
                      : ''}
              </small>
            )}
            {canReply && c.replySource && v.replySource && !receipt && c.stage === 'done' && (
              <button onClick={() => run(() => rpc('replyDone', { id: c.id, rev: c.rev }))}>
                补发完成回复
              </button>
            )}
          </div>
        )}
        {task ? (
          <div>
            {linked && data.inbox.writeTasks ? (
              <Toggle
                label="同步飞书任务状态"
                value={v.syncTask !== false}
                onChange={(syncTask) => patch({ syncTask })}
                hint={
                  pending
                    ? '正在同步'
                    : data.failures.some((f) => f.card === c.id && f.kind === 'task')
                      ? '回写失败，请核对'
                      : v.syncTask === false
                        ? '只在看板中变更状态'
                        : '同步完成、重开和已映射的清单状态'
                }
              />
            ) : (
              <button onClick={() => settings('enableSync')}>开启飞书任务同步 ↗</button>
            )}
            {linked && data.inbox.writeTasks && task.lists?.map(list=>
              <TaskList key={list} rpc={rpc} account={data.inbox.account} value={list} configure authorize={()=>settings('enableSync')} />)}
            {linked && data.inbox.writeComments ? (
              <Toggle
                label="发布阶段评论"
                hint="以本人身份在飞书任务下更新进行中、待回答、待验收、完成等节点。只发送阶段说明。"
                value={!!v.stageComments}
                onChange={(stageComments) => patch({ stageComments })}
              />
            ) : (
              <button onClick={() => settings('comments')}>配置任务评论权限 ↗</button>
            )}
            {linked &&
              data.inbox.writeTasks &&
              v.syncTask !== false &&
              c.syncTask !== false &&
              c.stage === 'done' &&
              !task.done &&
              !pending && (
                <button onClick={() => run(() => rpc('completeTask', { id: c.id, rev: c.rev }))}>
                  同步完成到飞书
                </button>
              )}
          </div>
        ) : c?.creation ? (
          <small>{data.creating?.includes(c.id) ? '正在创建关联任务' : '请核对飞书新建记录'}</small>
        ) : canCreate ? (
          <>
            <Toggle
              label="为当前卡片创建飞书任务"
              value={v.createFeishu}
              onChange={(createFeishu) =>
                patch({ createFeishu, watch: false, creationAccount: data.inbox.account })
              }
              hint={v.createFeishu ? '保存时同步标题，负责人为本人，完成和重开双向同步' : '保留本地任务'}
            />
            {v.createFeishu && listPicker(v.tasklist,tasklist=>patch({tasklist}))}
            {v.createFeishu && canWatch && (
              <Toggle
                label={'将' + watchLabel + '设为关注人'}
                value={v.watch}
                onChange={(watch) => patch({ watch })}
                hint="飞书可能通知关注人"
              />
            )}
          </>
        ) : (
          <div className="kb-link-setup">
            <small>任务先保存在本地，{data.inbox?.enabled ? '开启读写权限' : '连接个人收件箱'}后可同步到飞书。</small>
            <button onClick={() => settings(data.inbox?.enabled ? 'enableSync' : 'inbox')}>
              {data.inbox?.enabled ? '开启读写权限' : '连接收件箱'} <ExternalLink size={13} />
            </button>
          </div>
        )}
      </details>
      {s?.shared && (
        <div className="kb-group">
          <b>
            飞书 · {s.name} {c.assignment && ' → ' + c.assignment}
          </b>
          {!c.run && c.stage !== 'done' && (
            <Toggle
              label="允许提交人指派和执行此任务"
              hint="仍需具备对应的共享权限"
              value={v.allowDelegation}
              onChange={(allowDelegation) => patch({ allowDelegation })}
            />
          )}
          {c.checks?.map((x, i) => (
            <small key={i}>
              {x.done ? '☑' : '☐'} {x.title}
            </small>
          ))}
          {!changed && !c.run && !c.assignment && c.stage !== 'done' && sharedSource(sharing, s) && (
            <button
              disabled={invalid || v.stage === 'done'}
              onClick={() =>
                run(async () => {
                  await rpc('edit', { ...v, bindShared: true });
                  close();
                })
              }
            >
              {v.createFeishu ? '创建飞书任务' : '保存'}并指派给{' '}
              {sharing.name || sharing.skill || sharing.label}
              （不执行）
            </button>
          )}
          {c.run?.result && (
            <details>
              <summary>验收结果</summary>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.run.result}</p>{c.run.draft&&<p>回复草稿 · {c.run.draft}</p>}
            </details>
          )}
        </div>
      )}
      {c?.automation?.pending ? (
        <div className="kb-line">
          <span>{c.dependency&&data.cards.find(x=>x.id===c.dependency)?.stage!=='done'?'等待 K-'+c.dependency+' 完成':'等待自动处理'} · {c.automation.label}{c.automation.next && ' · 第 '+c.automation.attempt+' 次重试 '+new Date(c.automation.next).toLocaleTimeString()}</span>
          <button
            onClick={() =>
              run(async () => {
                await rpc('cancelAuto', { id: c.id, rev: c.rev });
                close();
              })
            }
          >
            取消排队
          </button>
        </div>
      ) : (
        c?.automation?.error && <p>自动处理暂停 · {c.automation.error}</p>
      )}
      {changed && <button onClick={() => set(c)}>任务有更新，点击重新载入</button>}
      {c?.run && (
        <div className="kb-group">
          <b>
            {c.run.label} · {c.run.status}
          </b>
          {c.run.automatic && c.run.result && (
            <details open={c.stage === 'review'}>
              <summary>Agent 答复 · 仅看板可见</summary>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.run.result}</p>{c.run.draft&&<p>回复草稿 · {c.run.draft}</p>}
            </details>
          )}
          <small>{[c.run.model, c.run.cwd].filter(Boolean).join(' · ')}</small>
          <div className="kb-line">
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
      {c?.agentReply && <AgentReply c={c} data={data} run={run} />}
      {c?.watch?.sessionId && c.watch.sessionId === v.target?.sessionId && (
        <div className="kb-group">
          <b>
            跟踪关联对话 ·{' '}
            {c.watch.busy ? '处理中' : c.watch.at ? (c.watch.failed ? '未成功结束' : '已给出结论') : '等待新的结论'}
          </b>
          <small>对话每次给出新结论都会记录为回复草稿。任务阶段和飞书任务状态由你决定，看板不会向该对话发送消息。</small>
        </div>
      )}
      {!c?.run?.live && !changed && (
        <Suggestions
          rpc={rpc}
          v={v}
          patch={patch}
          openChat={(id) => openChat(c, id)}
          newChat={
            c?.id &&
            ((x) =>
              run(async () => {
                const r = await rpc('newChat', {
                  id: c.id,
                  rev: c.rev,
                  cwd: x.cwd,
                  deviceId: x.deviceId,
                  workspaceId: x.workspaceId,
                });
                await openTaskChat(ctx, rpc, r.card, r.sessionId);
                close();
              }))
          }
        />
      )}
      <details className="kb-flow" ref={flow} open>
        <summary>
          <Icon name="flow" /> 完成后联动
        </summary>
        <div className="kb-rules">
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
            联动其他看板任务
            <select value={v.link || ''} onChange={(e) => patch({ link: e.target.value, linkStage: 'todo' })}>
              <option value="">不联动其他卡片</option>
              {data.cards
                .filter((t) => t.id !== v.id)
                .map((t) => (
                  <option value={t.id} key={t.id}>
                    K-{t.id} · {t.title}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {v.follow?.trim() && (
          <div className="kb-follow">
            <div className="kb-line">
              <span>后续任务</span>
              <div className="kb-segments">
                <button aria-pressed={!v.followFeishu} onClick={() => patch({ followFeishu: null })}>
                  仅看板
                </button>
                <button
                  aria-pressed={!!v.followFeishu}
                  onClick={() =>
                    patch({ followFeishu: v.followFeishu || { watch: false, account: data.inbox?.account } })
                  }
                >
                  后续也建飞书任务
                </button>
              </div>
            </div>
            {v.followFeishu &&
              (!canCreate ? (
                <small>请先在个人收件箱启用任务同步。</small>
              ) : (
                <>
                  {listPicker(v.followFeishu.list,list=>patch({followFeishu:{...v.followFeishu,list}}))}
                  {canWatch && (
                    <Toggle
                      label={s.kind === 'task' ? '将原任务创建人设为关注人' : '将原消息发送人设为关注人'}
                      value={v.followFeishu.watch}
                      onChange={(watch) => patch({ followFeishu: { ...v.followFeishu, watch } })}
                    />
                  )}
                  <small>
                    负责人为本人，按所选清单同步后续任务。{v.followFeishu.watch ? '飞书可能通知关注人。' : ''}
                  </small>
                </>
              ))}
          </div>
        )}
        {!!v.link && <SelectStage value={v.linkStage} onChange={(linkStage) => patch({ linkStage })} />}
        {!!(v.follow || v.link) && (
          <small>
            每次完成时执行，包括从数据源同步的完成。{v.follow ? '后续任务继承关联，不自动发送。' : ''}
          </small>
        )}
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
        <button disabled={invalid} onClick={() => save(false)}>
          {v.createFeishu ? '保存并创建飞书任务' : v.id ? '保存' : '创建任务'}
        </button>
        {c &&
          eligible(c) &&
          !c.target?.sessionId &&
          !c.automation?.pending &&
          ['inbox', 'todo'].includes(v.stage) && (
            <button disabled={invalid} onClick={() => save('auto')}>
              <Workflow size={15} /> 单次自动处理
            </button>
          )}
        {!c?.automation?.pending && !c?.run?.live && v.stage !== 'done' && !v.target?.watchOnly && (
          <button className="kb-major" disabled={invalid} onClick={() => save(true)}>
            <Icon name="agent" />
            {(v.createFeishu ? '创建飞书任务' : '保存') + (v.target?.sessionId ? '并接续' : '并指派')}
          </button>
        )}
      </footer>
    </>
  );
}
// The Agent's latest answer is a draft. Only the owner sends it to Feishu,
// and sending never changes the stage or the Feishu task status.
function AgentReply({ c, data, run }) {
  const [text, setText] = useState(() => Array.from(c.agentReply.text).slice(0, 1500).join(''));
  const s = c.source;
  const target = ['message', 'personal'].includes(s?.kind)
    ? s.kind === 'personal'
      ? '以本人身份回复原消息'
      : '由机器人回复原消息'
    : c.source?.kind === 'task' || c.feishuTask
      ? '发表为飞书任务评论'
      : '';
  const sent = data.outgoing?.find((x) => x.card === c.id);
  return (
    <div className="kb-group">
      <b>
        Agent 已回复 · {new Date(c.agentReply.at).toLocaleString()}
      </b>
      <small>阶段由你调整。确认内容后再发送，发送不会改变任务阶段或飞书任务状态。</small>
      {target ? (
        <>
          <textarea rows={6} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="kb-line">
            <button
              disabled={!text.trim() || sent?.status === 'waiting' || sent?.status === 'sending'}
              onClick={() => run(() => rpc('sendReply', { id: c.id, rev: c.rev, text }))}
            >
              回复到飞书 · {target}
            </button>
            {sent && (
              <small>
                {{ waiting: '排队发送', sending: '发送中', sent: '已发送', error: '发送失败', check: '请核对是否已发送' }[
                  sent.status
                ] || ''}
                {sent.error ? ' · ' + sent.error : ''}
              </small>
            )}
          </div>
        </>
      ) : (
        <details>
          <summary>查看结论</summary>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.agentReply.text}</p>
        </details>
      )}
    </div>
  );
}
function TaskChats({ openChat }) {
  const [query, search] = useState('');
  const [rows, show] = useState();
  const [error, warn] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    rpc('taskChats', {}, 'connect-kanban', controller.signal).then(show).catch(e => {
      if (!controller.signal.aborted) warn(e.message);
    });
    return () => controller.abort();
  }, []);
  const matches = rows?.filter(row => [row.number, row.title, row.label].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <h2><MessagesSquare size={18} />任务对话</h2>
    <input type="search" placeholder="搜索任务编号、标题或设备" aria-label="搜索任务对话" value={query} onChange={e => search(e.target.value)} />
    <div className="kb-task-chats">
      {error || (!rows ? '正在查找对话…' : !matches.length ? '未找到任务对话' : matches.map(row =>
        <button key={row.id} onClick={() => openChat(null, row.id)}>
          <span>{row.number}　{row.title}</span>
          <small>{row.label}{row.running && ' · 进行中'}</small>
        </button>))}
    </div>
  </>;
}

function Panel({ ctx }) {
  const [data, set] = useState({ cards: [], settings: {}, status: {}, failures: [] }),
    [detail, open] = useState(null),
    [search, query] = useState(''),
    [filter, source] = useState(''),
    [collapsed, fold] = useState([]),
    [searchCollapsed, foldSearch] = useState([]),
    [busy, lock] = useState(false),
    [error, warn] = useState(''),
    [notice, notify] = useState(null),
    [edges, setEdges] = useState([true, true]),
    [view, changeView] = useState('board');
  const draft = useRef(null);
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
  }, [view, collapsed, searchCollapsed, data.cards, search, filter]);
  const slide = (sign) =>
    grid.current?.scrollBy({
      left: sign * ((grid.current.querySelector('.kb-col:not(.mini)')?.offsetWidth || 310) + 16),
      behavior: 'smooth',
    });
  async function refresh(wait = false, signal) {
    const seq = ++ticket.current;
    const next = await rpc('list', { revision: revision.current, wait: wait === true }, 'connect-kanban',signal);
    if (seq !== ticket.current) return next.waitSupported;
    if (next.revision) revision.current = next.revision;
    set((d) =>
      !next.revision &&
      JSON.stringify(next.botStatus) === JSON.stringify(d.botStatus) &&
      JSON.stringify(next.status) === JSON.stringify(d.status)
        ? d
        : { ...d, ...next },
    );
    return next.waitSupported;
  }
  useEffect(() => {
    let current, timer;
    const tick = async () => {
      if (document.hidden) return;
      const request = current = new AbortController();
      let delay = 150;
      try { if (!await refresh(true, request.signal)) delay = 3500; }
      catch (e) {
        if (request.signal.aborted) return;
        warn(e.message);
        delay = 3500;
      }
      if (!request.signal.aborted) timer = setTimeout(tick,delay);
    };
    const stop = () => { clearTimeout(timer); current?.abort(); ticket.current++; };
    const visibility = () => { stop(); void tick(); };
    document.addEventListener('visibilitychange',visibility);
    void tick();
    return () => { stop(); document.removeEventListener('visibilitychange',visibility); };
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
  const recent = notice && data.cards.find(card => card.id === notice.id);
  const positioned = useRef(null);
  const close = () => {
    if (recent && positioned.current !== notice) reveal(recent);
    warn('');
    open(draft.current);
    draft.current = null;
  };
  const openChat = (card, id) => run(async () => {
    await openTaskChat(ctx, rpc, card, id);
    if (detail) close();
  });
  const openDetail = (value) => {
    notify(null);
    open(value);
  };
  const add = (stage) => open({ stage, title: '', description: '' });
  const move = (c, stage) => run(() => rpc('move', { id: c.id, rev: c.rev, stage }));
  function reveal(card) {
    query(prev => matchesSearch(card, prev) ? prev : '');
    source(prev => matchesSource(card, prev) ? prev : '');
    foldSearch([]);
    fold(prev => prev.includes(card.stage) ? prev.filter(stage => stage !== card.stage) : prev);
  }
  function saved(card, created, committed) {
    if (committed) {
      ticket.current++;
      set(prev => ({ ...prev, cards: mergeSaved(prev.cards, card) }));
    }
    if (created) {
      reveal(card);
      notify({ id: card.id });
    }
  }
  useEffect(() => {
    if (!recent || detail || positioned.current === notice) return;
    const node = grid.current?.querySelector('[data-card-id="' + recent.id + '"] .kb-face');
    if (!node) return;
    positioned.current = notice;
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    node.focus({ preventScroll: true });
  }, [recent, detail, notice, collapsed, search, filter]);
  useEffect(() => {
    if (!notice || detail) return;
    const timer = setTimeout(() => notify(null), 9000);
    return () => clearTimeout(timer);
  }, [notice, detail]);
  const searching = !!search.trim();
  const shown = data.cards
    .filter(c => matchesSource(c, filter) && matchesSearch(c, search))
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
        <button className="kb-connect" onClick={() => open('rules')}>
          <Workflow size={16} /> 自动处理
        </button>
        <button className="kb-connect" onClick={() => open('settings')}>
          <Database size={16} />
          数据源
          {(data.shares?.some((x) => x.bot.enabled) || data.inbox?.enabled || data.github?.enabled) && (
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
            onChange={(e) => { query(e.target.value); foldSearch([]); }}
          />
          {search && (
            <button aria-label="清空" onClick={() => query('')}>
              <X size={14} />
            </button>
          )}
        </div>
        <button className="kb-connect" onClick={() => open('chats')}><MessagesSquare size={15} />任务对话</button>
        <label className="kb-filter">
          <ListFilter size={16} />
          <select aria-label="筛选来源" value={filter} onChange={(e) => { source(e.target.value); foldSearch([]); }}>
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
      {!detail && recent && (
        <div className="kb-saved" role="status">
          <Check size={16} />
          <span>已创建 K-{recent.id} · {labels[stages.indexOf(recent.stage)]}</span>
          <button className="kb-receipt" aria-label="查看详情" onClick={() => openDetail(recent)}>
            <strong>{recent.title}</strong>查看详情
          </button>
          <button aria-label="关闭提示" onClick={() => notify(null)}><X size={15} /></button>
        </div>
      )}
      {data.inbox?.enabled && data.inbox.tasks && !data.inbox.writeTasks && (
        <div className="kb-line">
          <small>飞书任务仅收取，完成卡片不会勾选原任务。</small>
          <button onClick={() => open('enableSync')}>开启完成同步</button>
        </div>
      )}
      {data.failures.length > 0 && (
        <details>
          <summary>有 {data.failures.length} 条飞书回写需要处理</summary>
          <div className="kb-folders">
            {data.failures.map((f) => (
              <div className="kb-error" key={f.id}>
                K-{f.card} · {f.kind === 'comment' ? '阶段评论 · ' : ''}
                {f.error}
                <button
                  disabled={
                    f.kind !== 'message'
                      ? !data.inbox?.enabled
                      : !data.shares?.some(
                          (x) =>
                            x.bot.enabled &&
                            x.id === (data.cards.find((c) => c.id === f.card)?.source?.shareId || ''),
                        )
                  }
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
          {...{ shown, view, grid, searching, move, add, busy, openChat }}
          open={openDetail}
          collapsed={searching ? searchCollapsed : collapsed}
          fold={searching ? foldSearch : fold}
          connected={data.shares?.some((x) => x.bot.enabled) || data.inbox?.enabled || data.github?.enabled}
        />
      )}
      {detail && (
        <dialog
          ref={dialog}
          aria-label={detail === 'chats' ? '任务对话' : detail === 'rules' ? '自动处理' : typeof detail === 'string' ? '数据源' : '任务'}
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) close();
          }}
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
            {detail === 'chats' ? (
              <TaskChats openChat={openChat} />
            ) : detail === 'rules' ? (
              <Automation {...{ctx,data,run,rpc,Rules}} />
            ) : typeof detail === 'string' ? (
              <Settings ctx={ctx} initial={detail === 'settings' ? '' : detail} {...{ data, run, close }} />
            ) : (
              <Detail
                settings={(page, card) => {
                  draft.current = card;
                  open(page);
                }}
                saved={saved}
                initial={detail}
                openChat={openChat}
                {...{ data, run, ctx, close }}
              />
            )}
          </fieldset>
        </dialog>
      )}
    </section>
  );
}
export function apply(ctx) {
  const updates = registerUpdates(ctx,rpc);
  ctx.effect(() => {
    const el = document.createElement('style');
    el.textContent = css + updates;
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
  const tab = 'connect-kanban.tasks';
  const label = () => '任务';
  const openBoard = () => ctx.get('layout')?.selectPanel(id);
  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id: tab,
      kind: 'kb-tasks',
      multiple: false,
      priority: 'extension',
      title: label,
      guide: [{ id: tab, order: 30, title: label, description: () => '查看、处理这个对话关联的看板任务', icon: Icon }],
    }),
  );
  ctx.slots.inject('sidebar.right.pane.tab', () =>
    ctx.slots.register(
      { name: 'sidebar.right.pane.tab', key: tab, inject: (sessionId) => ({ sessionId }) },
      ({ sessionId }) => <SessionTasks key={sessionId} sessionId={sessionId} rpc={rpc} openBoard={openBoard} />,
    ),
  );
}

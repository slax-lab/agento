import { enabled, featureScope } from './enhancements.mjs';
import { registerActivity, StepMark } from './agent-activity.jsx';
import { NativePanel, Authorize } from './native-panel.jsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { phase, phaseLabels, activityTabs, groupActivity } from './agent-activity.mjs';
import {
  Button, SegmentedControl, IconAgentsOutlineRegular,
  IconChevronRightOutlineRegular, IconRefreshOutlineRegular, IconTerminalOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { mentionOptions, mentionRef } from './mentions.mjs';
import { maxMembers } from './task-group.mjs';
import { rpc, useRequest, Status } from './requests.jsx';
import { RewindAction } from './rewind.jsx';

const labels = {
  submitting: '提交中',
  accepted: '已接收',
  pendingInit: '启动中',
  pending: '待处理',
  in_progress: '进行中',
  inProgress: '进行中',
  running: '进行中',
  working: '进行中',
  suspended: '暂停',
  needs_attention: '待处理',
  completed: '已完成',
  failed: '失败',
  errored: '失败',
  stopped: '已停止',
  unknown: '状态待核实',
  interrupted: '已中断',
  shutdown: '已关闭',
  notFound: '未找到',
  timed_out: '超时',
  killed: '已终止',
  lost: '已断开',
  idle: '空闲',
  active: '进行中',
};
const info = (value) => (typeof value === 'object' ? JSON.stringify(value, null, 2) : value);
const text = (value) => labels[value] || value;
function useTool(sessionId, action, extra = {}, poll) {
  return useRequest('tools', { sessionId, action, ...extra }, poll);
}
function Title({ name, query }) {
  return (
    <>
      <div className="ac-bar">
        <strong>{name}</strong>
        <button disabled={query.busy} onClick={() => query.load()}>
          刷新
        </button>
      </div>
      <Status {...query} />
    </>
  );
}
function Confirm({ label, onConfirm, warning }) {
  const [armed, set] = useState(false);
  useEffect(() => {
    if (armed) {
      const t = setTimeout(() => set(false), 6500);
      return () => clearTimeout(t);
    }
  }, [armed]);
  return (
    <button
      className={armed ? 'ac-warn' : ''}
      title={warning}
      onClick={() => {
        set(!armed);
        if (armed) onConfirm();
      }}
    >
      {armed ? '确认' + label + '？' : label}
    </button>
  );
}
// The Session is the identity for both the native input and the side pane.
// Keep no global selection or clipboard listener.
const paneEvents = new EventTarget();
const paneIntents = new Map();
function openPane(ctx, sid, kind, payload = {}) {
  const key = sid + '/' + kind;
  paneIntents.set(key, payload);
  if (paneIntents.size > 24) paneIntents.delete(paneIntents.keys().next().value);
  ctx.sidebarRight.openTab(kind);
  paneEvents.dispatchEvent(new CustomEvent(key, { detail: payload }));
}
function usePane(sid, kind, apply) {
  useEffect(() => {
    const key = sid + '/' + kind;
    const handle = () => {
      const intent = paneIntents.get(key);
      if (intent) {
        paneIntents.delete(key);
        apply(intent);
      }
    };
    paneEvents.addEventListener(key, handle);
    handle();
    return () => paneEvents.removeEventListener(key, handle);
  }, [sid, kind, apply]);
}
const nextPaint = () => new Promise((resolve) => requestAnimationFrame(resolve));
async function locateMessage(ctx, sid, item) {
  const session = ctx.sessions.binding(sid)?.session;
  if (!session || !item.number) throw Error('记录尚未载入，请先刷新');
  const find = () => {
    const selector = '[data-chat-turn="' + Number(item.number) + '"]';
    const key = item.messageId && CSS.escape(item.messageId);
    return (
      (key && document.querySelector(selector + '[data-chat-node-key*="' + key + '"]')) ||
      document.querySelector(
        selector + '[data-chat-flow-kind*="' + (item.type === 'user_message' ? 'user' : 'assistant') + '"]',
      ) ||
      document.querySelector(selector)
    );
  };
  let el = find();
  if (!el && item.seq != null && session.loadThrough) {
    await session.loadThrough(item.seq);
    await nextPaint();
    await nextPaint();
    el = find();
  }
  if (!el) throw Error('暂时未找到这一轮，请先在主对话中加载更早记录');
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  el.animate([{ backgroundColor: 'rgba(82,132,245,.19)' }, { backgroundColor: 'transparent' }], {
    duration: 1350,
  });
}

function Transcript({ sid, run, quote, child, provider, ctx, rewind, mine = false, task = false }) {
  const [onlyMe, setOnlyMe] = useState(mine),
    [notice, setNotice] = useState('');
  const main = !child && !task;
  const native = main && !sid.startsWith('agent-connect-');
  const [parent, setParent] = useState(false),
    [filter, setFilter] = useState(''),
    [limit, setLimit] = useState(24);
  usePane(sid, 'ac-history', (payload) => {
    setOnlyMe(!!payload.mine);
    setParent(false);
  });
  const action = parent ? 'parent' : child ? 'child' : 'transcript';
  const [prior, setPrior] = useState([]),
    [cursor, setCursor] = useState();
  const query = useTool(sid, action, { child }, (v) =>
    ((task || child) && (v.status === 'active' || v.running)) || v.ready === false ? 2500 : 0,
  );
  const reload = query.load;
  useEffect(() => {
    if (action !== 'transcript') return;
    function refresh(event) {
      if (event.detail !== sid) return;
      setPrior([]);
      setCursor(undefined);
      setNotice('');
      void reload();
    }
    document.addEventListener('agent-connect:rewound', refresh);
    return () => document.removeEventListener('agent-connect:rewound', refresh);
  }, [action, sid, reload]);
  const items = [...prior, ...(query.data?.items || [])];
  const hits = items.filter(
    (i) =>
      (!onlyMe || i.type === 'user_message') &&
      (!filter || (i.text + ' ' + (i.output || '')).toLowerCase().includes(filter.toLowerCase())),
  );
  const advance = prior.length ? cursor : query.data?.cursor;
  const older = async () => {
    if (action === 'transcript') await query.load({ older: true });
    else {
      const v = await run(action, { child, cursor: advance });
      if (v) {
        setPrior([...v.items, ...prior]);
        setCursor(v.cursor);
      }
    }
    setLimit((n) => n + 24);
  };
  return (
    <>
      <Title
        name={
          parent
            ? '分叉前的对话'
            : child
              ? query.data?.name || '子 Agent 记录'
              : task
                ? '任务对话'
                : native ? '撤回消息' : '对话记录'
        }
        query={query}
      />
      {!child && !task && provider?.startsWith('codex') && (
        <button
          onClick={() => {
            setPrior([]);
            setCursor();
            setParent(!parent);
          }}
        >
          {parent ? '返回当前对话' : '查看分叉来源'}
        </button>
      )}
      <div className="ac-bar">
        <input
          type="search"
          aria-label="搜索对话"
          placeholder="搜索已载入的记录"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <small>{hits.length} 条</small>
        {!native && <button aria-pressed={onlyMe} onClick={() => setOnlyMe(!onlyMe)}>
          我的提问
        </button>}
      </div>
      {notice && <small role="status">{notice}</small>}
      {hits.length > limit ? (
        <button onClick={() => setLimit((n) => n + 24)}>展开更早记录</button>
      ) : (
        (query.data?.more || advance != null) && (
          <button disabled={query.busy} onClick={older}>
            加载上一页
          </button>
        )
      )}
      {!hits.length && !query.busy && !query.error && (
        <small>{parent ? '未找到可读取的来源记录' : '暂无匹配记录'}</small>
      )}
      {hits.slice(-limit).map((i, index, arr) => (
        <article key={i.turn + ':' + i.id}>
          <small>{i.type === 'user_message' ? '你' : i.type === 'subagent' ? '子 Agent' : '助手'}</small>
          <div className="ac-prose">
            {i.text}
            {i.output && '\n' + i.output}
          </div>
          <div className="ac-bar">
            <button onClick={() => quote(i.text)}>引用</button>
            <button onClick={() => quote(i.text, true)}>复制</button>
            {main && !parent && (
              <>
                <button
                  onClick={() => {
                    setNotice('');
                    locateMessage(ctx, sid, i).catch((e) => setNotice(e.message));
                  }}
                >
                  定位
                </button>
                {i.type === 'user_message' && (
                  <button
                    onClick={() => {
                      const input = ctx.conversation.input.for(ctx.sessions.binding(sid).ctx);
                      if (input.actions.insertText(i.text, input.actions.captureInsertion())) {
                        input.focus();
                        setNotice('已放入输入框，编辑后再发送');
                      } else setNotice('当前输入框不可编辑');
                    }}
                  >
                    再次编辑
                  </button>
                )}
                {rewind && i.opener && (
                  <RewindAction enabled={rewind} ctx={ctx} sid={sid} messageId={i.messageId} label="从这里撤回" />
                )}
              </>
            )}
            {!child &&
              !parent &&
              !task &&
              i.done &&
              (provider?.startsWith('codex') || provider === 'kimi') &&
              arr[index + 1]?.turn !== i.turn && (
                <button onClick={() => run('fork', { turn: i.turn }, true)}>从此处分叉</button>
              )}
          </div>
        </article>
      ))}
    </>
  );
}
function Output({ sid, id }) {
  const row = useTool(sid, 'job', { id, op: 'watch' }, () => 1600);
  return (
    <>
      <Status {...row} />
      <pre>{row.data?.output || '正在等待输出…'}</pre>
    </>
  );
}
function PlanSteps({ entries }) {
  if (!entries?.length) return null;
  return (
    <ol className="ac-work-steps">
      {entries.map((step, index) => {
        const status = phase(step.status);
        return (
          <li key={index} data-phase={status}>
            <StepMark status={status} />
            {step.step || step.content || step.title}
          </li>
        );
      })}
    </ol>
  );
}

function WorkItem({ Icon, title, description, status, children, focused }) {
  const [open, setOpen] = useState(false);
  const state = phase(status);
  if (focused)
    return (
      <div className="ac-work-focused">
        <h3>
          <Icon size={16} />
          {title}
          <span data-phase={state}>{labels[status] || phaseLabels[state]}</span>
        </h3>
        <div className="ac-work-body">{children}</div>
      </div>
    );
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Icon size={16} />
        <span className="ac-work-name">{title}</span>
        <span data-phase={state}>{labels[status] || phaseLabels[state]}</span>
        <IconChevronRightOutlineRegular size={14} />
        {description && <span className="ac-work-caption">{description}</span>}
      </summary>
      {open && <div className="ac-work-body">{children}</div>}
    </details>
  );
}

function Activity({ sid, kind, run, quote }) {
  const [target, setTarget] = useState();
  const planOnly = kind === activityTabs.plan;
  const agentsOnly = kind === activityTabs.agent;
  const jobsOnly = kind === activityTabs.job;
  const [child, setChild] = useState(''),
    [watch, setWatch] = useState(''),
    [cursor, setCursor] = useState();
  usePane(
    sid,
    kind,
    useCallback(({ item }) => {
      setTarget(item);
      setChild('');
      setWatch('');
      setCursor();
    }, []),
  );
  const query = useTool(
    sid,
    'activity',
    { cursor, section: planOnly ? 'plan' : agentsOnly ? 'agent' : 'job' },
    (v) =>
      !child &&
      (v.running ||
        (jobsOnly && v.jobs.some((j) => j.active)) ||
        (agentsOnly && v.children.some((c) => phase(c.status) === 'running')))
        ? 4000
        : 0,
  );
  const d = query.data;
  const control = async (j, op) => {
    await run('job', { op, id: j.id, process: j.process, item: j.item, confirm: j.id });
    setWatch('');
    await query.load();
  };
  if (child)
    return (
      <>
        <button onClick={() => setChild('')}>‹ 返回任务</button>
        <Transcript {...{ sid, run, child, quote }} />
      </>
    );
  const plan = d?.plan ?? d?.plans?.[d.planTurn]?.entries ?? [];
  const explanation = d?.explanation ?? d?.plans?.[d.planTurn]?.explanation;
  const groups = groupActivity(d?.children || [], d?.jobs || []);
  const agents = !agentsOnly ? [] : groups.agents.filter((a) => !target || 'agent/' + a.child.id === target);
  const tasks = !jobsOnly ? [] : groups.tasks.filter((j) => !target || 'job/' + j.id === target);
  const empty = planOnly
    ? !d?.goal && !plan.length && !explanation
    : agentsOnly
      ? !agents.length
      : !tasks.length && !d?.note;
  const jobControls = (j, actions) => (
    <>
      <div className="ac-work-actions">
        {actions}
        {j?.active && (
          <>
            {!j.process && (
              <button onClick={() => setWatch(watch === j.id ? '' : j.id)}>
                {watch === j.id ? '收起输出' : '查看输出'}
              </button>
            )}
            {!j.process && !j.background && (
              <button onClick={() => control(j, 'background')}>转入后台</button>
            )}
            <Confirm label="停止" onConfirm={() => control(j, 'stop')} />
          </>
        )}
      </div>
      {j?.active && watch === j.id && <Output sid={sid} id={j.id} />}
    </>
  );
  return (
    <div className="ac-work">
      <button
        className="ac-work-refresh"
        title="刷新"
        aria-label="刷新任务"
        disabled={query.busy}
        onClick={() => query.load()}
      >
        <IconRefreshOutlineRegular size={16} />
      </button>
      <Status {...query} />
      {planOnly && d?.goal && (
        <section>
          <h3>目标</h3>
          <div className="ac-prose">{d.goal.objective || info(d.goal)}</div>
        </section>
      )}
      {planOnly && (!!plan.length || explanation) && (
        <section>
          <h3>
            任务计划{' '}
            {!!plan.length && (
              <span>
                {plan.filter((p) => phase(p.status) === 'done').length}/{plan.length}
              </span>
            )}
          </h3>
          {explanation && <div className="ac-prose">{explanation}</div>}
          <PlanSteps entries={plan} />
        </section>
      )}
      {!!agents.length && (
        <section>
          {!target && (
            <h3>
              子 Agent <span>{agents.length}</span>
            </h3>
          )}
          {agents.map(({ child: a, jobs }, i) => {
            const name = a.path || a.role || '成员 ' + (a.index ?? i + 1);
            const entries = d.childPlans?.[a.id]?.entries;
            const step = entries?.find((s) => phase(s.status) === 'running');
            const meta = [a.role !== name && a.role, a.model, a.effort].filter(Boolean).join(' · ');
            return (
              <WorkItem
                key={a.id}
                focused={!!target}
                Icon={IconAgentsOutlineRegular}
                title={name}
                status={a.status}
                description={step?.step || a.prompt}
              >
                {meta && <small>{meta}</small>}
                {a.prompt && <div className="ac-prose">{a.prompt}</div>}
                <PlanSteps entries={entries} />
                {a.message && <div className="ac-prose">{info(a.message)}</div>}
                {jobControls(
                  jobs.length === 1 ? jobs[0] : null,
                  <>
                    <button onClick={() => setChild(a.id)}>查看记录</button>
                    {a.message && <button onClick={() => quote(info(a.message))}>引用结果</button>}
                  </>,
                )}
                {jobs.map((j) => (
                  <div key={j.id}>
                    {(jobs.length > 1 || (j.command && j.command !== a.prompt)) && (
                      <code>
                        {j.command || j.task} · {text(j.status)}
                      </code>
                    )}
                    {j.message && j.message !== a.message && (
                      <div className="ac-prose">{info(j.message)}</div>
                    )}
                    {jobs.length > 1 && j.active && jobControls(j)}
                  </div>
                ))}
              </WorkItem>
            );
          })}
        </section>
      )}
      {jobsOnly && (!!tasks.length || d?.note) && (
        <section>
          {!target && <h3>后台任务 {!!tasks.length && <span>{tasks.length}</span>}</h3>}
          {d.note && <small>{d.note}</small>}
          {tasks.map((j) => (
            <WorkItem
              key={j.id}
              focused={!!target}
              Icon={IconTerminalOutlineRegular}
              title={j.kind === 'terminal' ? '终端' : j.kind === 'subagent' ? '子 Agent' : j.kind || '任务'}
              description={j.command || j.task}
              status={j.status}
            >
              <code>{j.command || j.task}</code>
              <small>
                {[j.cwd, j.background && '后台', j.cpu != null && 'CPU ' + Number(j.cpu).toFixed(1) + '%']
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {j.message && <div className="ac-prose">{info(j.message)}</div>}
              {j.active && jobControls(j)}
            </WorkItem>
          ))}
        </section>
      )}
      {d && empty && (
        <div className="ac-work-empty">
          {target
            ? '此项已不在当前任务列表中'
            : planOnly
              ? '暂无执行计划'
              : agentsOnly
                ? '暂无子 Agent'
                : '暂无后台任务'}
        </div>
      )}
      {jobsOnly && !target && (cursor || d?.cursor) && (
        <div className="ac-work-actions">
          {cursor && <button onClick={() => setCursor()}>首页</button>}
          {d?.cursor && <button onClick={() => setCursor(d.cursor)}>下一页</button>}
        </div>
      )}
    </div>
  );
}
function Destination({ devices, value, choose }) {
  return (
    <select aria-label="目标 Agent" value={value} onChange={(e) => choose(e.target.value)}>
      <option value="">选择目标 Agent</option>
      {devices
        ?.filter((d) => d.online)
        .map((d) => (
          <option key={d.id} value={d.id}>
            {d.label}
          </option>
        ))}
    </select>
  );
}
const activeTask = t => ['accepted', 'running', 'submitting', 'needs_attention'].includes(t.status);
const emptyMember = () => ({ deviceId: '', cwd: '', role: '' });

function Tasks({ sid, run, open, quote, canDispatch }) {
  const [peek, setPeek] = useState(''), [all, setAll] = useState(false);
  const [mode, setMode] = useState('wait'), [members, setMembers] = useState([emptyMember()]);
  const [prompt, setPrompt] = useState(''), [batch, setBatch] = useState();
  const intent = useRef({});
  const devices = useRequest('targets', {});
  const query = useTool(sid, 'tasks', { all }, rows =>
    rows.some(activeTask) || batch?.wait && batch.results.some(r => !r.error && !rows.some(t => t.source === sid && t.requestKey === r.requestKey))
      ? batch?.wait ? 1500 : 5000 : 0);
  const targets = devices.data?.devices || [];
  const change = (index, value) => setMembers(ms => ms.map((m, i) => i === index ? { ...m, ...value } : m));
  const selectMode = next => {
    setMode(next);
    if (next === 'cluster' && members.length < 2) setMembers(ms => [...ms, emptyMember()]);
  };
  usePane(sid, 'ac-tasks', ({ member, cluster }) => {
    if (cluster) selectMode('cluster');
    if (member) { setMode('wait'); change(0, member); }
    if (member || cluster) setBatch(undefined);
  });
  const selected = mode === 'wait' ? members.slice(0, 1) : members;
  const valid = prompt.trim() && selected.every(m => m.cwd.startsWith('/') &&
    targets.some(d => d.id === m.deviceId && d.online));
  const dispatch = async () => {
    const plan = { mode, members: mode === 'wait' ? selected.map(m => ({ ...m, role: '' })) : selected, prompt };
    const key = JSON.stringify(plan);
    if (intent.current.key !== key) intent.current = { key, id: mode + '-' + crypto.randomUUID() };
    const results = await run('dispatchGroup', { ...plan, requestKey: intent.current.id });
    if (!results) return;
    setBatch({ results, wait: mode !== 'background', cluster: mode === 'cluster' });
    if (!results.some(r => r.error)) {
      setPrompt('');
      intent.current = {};
    }
    await query.load();
  };
  const rows = query.data || [];
  const jobs = batch?.results.map(r => rows.find(t => t.source === sid && t.requestKey === r.requestKey) || r) || [];
  const remaining = jobs.filter(t => activeTask(t) || (!t.status && !t.error)).length;
  const waiting = batch?.wait && remaining > 0;
  const summaries = jobs.flatMap((t, i) => t.summary ? [
    (batch.cluster ? '成员 ' + (i + 1) + ' · ' : '') + t.deviceName + ' · ' + t.cwd + '\n' + t.summary,
  ] : []);
  return (
    <>
      <Status {...query} />
      {peek && (
        <>
          <div className="ac-bar">
            <button onClick={() => setPeek('')}>收起任务对话</button>
            <button onClick={() => open(peek)}>打开完整对话</button>
          </div>
          <Transcript key={peek} sid={peek} task {...{ run, quote }} />
        </>
      )}
      {batch && <div role="status" className="ac-task-progress">
        <div className="ac-bar">
          <strong>{remaining ? (waiting ? '等待结果' : '后台执行') :
            jobs.every(t => t.status === 'completed') ? '任务完成' : '请检查任务状态'} · {jobs.length - remaining}/{jobs.length}</strong>
          {waiting && <button onClick={() => setBatch({ ...batch, wait: false })}>转到后台</button>}
          {!waiting && <button onClick={() => setBatch(undefined)}>收起</button>}
        </div>
        {jobs.map(t => <small key={t.requestKey}>{t.deviceName || targets.find(d => d.id === t.deviceId)?.label} · {t.error || text(t.status) || '已接收'}</small>)}
        {!remaining && summaries.length > 0 && <button onClick={() => quote(summaries.join('\n\n'))}>
          {batch.cluster ? '将集群结果引用到当前对话' : '引用到当前对话'}
        </button>}
      </div>}
      {!waiting && canDispatch && <>
        <Status {...devices} />
        <SegmentedControl id="ac-dispatch-mode" label="执行方式" value={mode} onChange={selectMode}
          options={[{ value: 'wait', label: '等待' }, { value: 'background', label: '异步并发' }, { value: 'cluster', label: 'Agent 集群' }]} />
        <small>{mode === 'wait' ? '等待远程回复，完成后可引用到当前对话。' :
          mode === 'background' ? '任务在后台并行运行，可继续派发。' : '给成员分配不同工作，完成后汇总回复。'}</small>
        <textarea rows={3} maxLength={180000} aria-label="任务内容" placeholder="要派发的任务" value={prompt} onChange={e => setPrompt(e.target.value)} />
        {selected.map((member, i) => {
          const target = targets.find(d => d.id === member.deviceId);
          return <div key={i} className="ac-member">
            <div className="ac-bar">
              <Destination devices={targets} value={member.deviceId}
                choose={id => change(i, { deviceId: id, cwd: targets.find(d => d.id === id)?.projects[0] || '' })} />
              {selected.length > (mode === 'cluster' ? 2 : 1) &&
                <button onClick={() => setMembers(ms => ms.filter((_, j) => j !== i))}>移除</button>}
            </div>
            <input aria-label="目标项目" placeholder="目标设备的项目绝对路径" list={'ac-projects-' + i}
              value={member.cwd} onChange={e => change(i, { cwd: e.target.value })} />
            <datalist id={'ac-projects-' + i}>{target?.projects.map(p => <option key={p} value={p} />)}</datalist>
            {mode !== 'wait' && <input aria-label={'成员 ' + (i + 1) + ' 分工'} maxLength={8000}
              placeholder="该成员的分工（可选）" value={member.role} onChange={e => change(i, { role: e.target.value })} />}
          </div>;
        })}
        {mode !== 'wait' && members.length < maxMembers &&
          <button onClick={() => setMembers(ms => [...ms, emptyMember()])}>＋ 添加成员</button>}
        <button className="ac-primary" disabled={!valid} onClick={dispatch}>
          {mode === 'wait' ? '派发并等待' : mode === 'background' ? '在后台派发' : '启动集群'}{selected.length > 1 ? ' · ' + selected.length : ''}
        </button>
      </>}
      <div className="ac-bar">
        <strong>{all ? '全部任务' : '本对话任务'}</strong>
        <button disabled={query.busy} onClick={() => { void query.load(); void devices.load(); }}>刷新</button>
        <button onClick={() => setAll(!all)}>{all ? '仅本对话' : '查看全部'}</button>
      </div>
      {!rows?.length && <small>暂无任务</small>}
      {rows?.map((t) => (
        <article key={t.id}>
          <div className="ac-bar">
            <b>{t.deviceName}</b>
            <small>{text(t.status)}</small>
          </div>
          <small>{t.cwd}</small>
          <div className="ac-prose">{t.prompt}</div>
          {(t.summary || t.error) && <div className="ac-prose">{t.summary || t.error}</div>}
          <div className="ac-bar">
            {t.target?.startsWith('agent-connect-') && t.target !== sid && (
              <button onClick={() => setPeek(t.target)}>查看对话</button>
            )}
            {t.target && t.target !== sid && (
              <button onClick={() => open(t.target)}>
                {t.status === 'needs_attention' ? '前往处理' : '打开结果'}
              </button>
            )}
            {t.source && t.source !== sid && !t.source.startsWith('assistant:') && (
              <button onClick={() => open(t.source)}>来源</button>
            )}
            {t.summary && <button onClick={() => quote(t.summary)}>引用结果</button>}
          </div>
        </article>
      ))}
    </>
  );
}
function Handoff({ run, cap }) {
  const [deviceId, setDevice] = useState(''),
    [mode, setMode] = useState('summary'),
    [value, setValue] = useState(''),
    [preview, setPreview] = useState();
  const targets = cap.targets.filter((d) => d.online && d.id !== cap.deviceId);
  if (!targets.length) return <small>没有其他在线 Agent 可接手</small>;
  return (
    <>
      <strong>交给其他 Agent 接手</strong>
      <small>目标设备需要能访问 {cap.cwd}</small>
      <Destination devices={targets} value={deviceId} choose={setDevice} />
      {targets.some((d) => d.id === deviceId) && (
        <>
          <select aria-label="传递上下文" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="summary">传递摘要</option>
            <option value="full">传递完整上下文</option>
          </select>
          <button onClick={async () => setPreview(await run('handoffPreview'))}>查看传递范围</button>
          {preview && <small>{preview.turns} 轮 · 约 {preview[mode]} 字符</small>}
          <textarea placeholder="给接手 Agent 的补充说明（选填）" rows={3} value={value} onChange={(e) => setValue(e.target.value)} />
          <Confirm label="交给该 Agent 接手" onConfirm={() => run('handoff', { deviceId, mode, text: value }, true)} />
        </>
      )}
    </>
  );
}
function Controls({ cap, run, sid, open, ctx }) {
  const [c, set] = useState(cap.controls || {}),
    [target, type] = useState('uncommittedChanges'),
    [arg, setArg] = useState('');
  const [servers, show] = useState(),
    [done, setDone] = useState('');
  const permissionEdited = useRef(false);
  const change = (k, v) => {
    if (k === 'permission') permissionEdited.current = true;
    set({ ...c, [k]: v });
    setDone('');
  };
  const focusRef = useRef();
  usePane(sid, 'ac-controls', ({ field, skill }) => {
    if (!field) return;
    if (skill) change('skillName', skill);
    const el = focusRef.current?.querySelector('[data-ac-field="' + field + '"]');
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if ((field === 'mcpStatus' && !servers) || field==='native') el.click();
    } else setDone('当前 Agent 不支持这条命令');
  });
  const can = (key) => cap.actions?.includes(key);
  return (
    <>
      <strong
        ref={(el) => {
          focusRef.current = el?.parentElement;
        }}
      >
        发送选项
      </strong>
      {cap.readOnly && <small>{cap.readOnly}</small>}
      {[
        ['permission', '权限', cap.permissions],
        ['mode', '模式', cap.plan ? cap.modes?.filter(m=>!['plan','default'].includes(m.id)) : cap.modes],
        ['skillName', '技能', cap.skills],
      ].map(([key, label, options]) =>
        options?.length ? (
          <label key={key}>
            {label}
            <select data-ac-field={key} value={c[key] || (key === 'mode' && cap.mode) || ''} onChange={(e) => change(key, e.target.value)}>
              <option value="">沿用默认</option>
              {options.map((o) => (
                <option key={o.id || o.name} value={o.id || o.name} title={o.detail || o.description}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : null,
      )}
      <small>{cap.permissions?.find((p) => p.id === c.permission)?.detail}</small>
      {cap.plan && (
        <label>
          <input
            data-ac-field="plan"
            type="checkbox"
            checked={c.plan ?? !!cap.planMode}
            onChange={(e) => change('plan', e.target.checked)}
          />
          计划模式
        </label>
      )}
      {cap.swarm && <label><input type="checkbox" data-ac-field="swarm" checked={c.swarm ?? !!cap.swarmMode}
        onChange={e=>change('swarm',e.target.checked)} />Agent 集群</label>}
      {cap.tower && <label><input type="checkbox" checked={c.tower ?? !!cap.towerMode}
        onChange={e=>change('tower',e.target.checked)} />Tower 模式</label>}
      {cap.goal && (
        <input
          data-ac-field="goal"
          value={c.goal || ''}
          onChange={(e) => change('goal', e.target.value)}
          placeholder={cap.goalValue?.objective || '设置持续目标'}
        />
      )}
      <button
        className="ac-primary"
        onClick={async () => {
          const updates = { ...c };
          if (!permissionEdited.current) delete updates.permission;
          if (await run('controls', updates)) {
            permissionEdited.current = false;
            setDone(cap.nativeActions?.includes('configure') ? '设置已保存，技能随下一条消息发送。' : '已保存，下次发送时生效。');
          }
        }}
      >
        应用到对话
      </button>
      {done && <small>{done}</small>}
      <NativePanel key={sid} {...{cap,run,sid,Confirm,openSession:open}} insert={async text=>{
        const input=ctx.conversation.input.for(ctx.sessions.binding(sid).ctx);
        if (input.insertQuote(text)) input.focus();
        else {await navigator.clipboard.writeText(text);setDone('已复制执行提示，请粘贴到输入框');}
      }} />
      <button data-ac-field="mcpStatus" onClick={async () => show(await run('mcpStatus'))}>
        查看 MCP 服务
      </button>
      {servers && (
        <>
          <small>
            {servers.supported ? '已加载 ' + servers.servers.length + ' 个服务' : '当前设备未提供 MCP 状态'}
          </small>
          {servers.servers.map((s) => (
            <div key={s.name}>
              {s.name} · {s.status} · {s.tools} 个工具
              {['需要登录','登录已过期'].includes(s.status) && (cap.provider?.startsWith('codex') || cap.nativeActions?.includes('oauth')) &&
                <Authorize {...{run,sid}} name={s.name} />}
            </div>
          ))}
        </>
      )}
      {cap.review && (
        <>
          <strong>代码审查</strong>
          <select
            data-ac-field="review"
            aria-label="审查范围"
            value={target}
            onChange={(e) => {
              type(e.target.value);
              setArg('');
            }}
          >
            <option value="uncommittedChanges">未提交更改</option>
            <option value="baseBranch">对比分支</option>
            <option value="commit">指定提交</option>
            <option value="custom">自定义要求</option>
          </select>
          {target !== 'uncommittedChanges' && (
            <input
              placeholder="分支名、提交哈希或要求"
              value={arg}
              onChange={(e) => setArg(e.target.value)}
            />
          )}
          <button
            onClick={() =>
              run('review', { target: { type: target, branch: arg, sha: arg, instructions: arg } })
            }
          >
            开始审查
          </button>
        </>
      )}
      <strong>管理对话</strong>
      <div className="ac-bar">
        {cap.compact && <button onClick={() => run('compact')}>压缩上下文</button>}
        {can('fork') && <button onClick={() => run('fork', {}, true)}>分叉</button>}
        {can('archive') && <Confirm label="归档" onConfirm={() => run('archive')} />}
        {can('delete') && <Confirm label="删除对话" onConfirm={() => run('delete')} />}
      </div>
    </>
  );
}
function Details(props) {
  const query = useTool(props.sid, 'capabilities');
  const Body = props.kind === 'ac-handoff' ? Handoff : Controls;
  return (
    <>
      <Status {...query} />
      {query.data && <Body {...props} cap={query.data} />}
    </>
  );
}

export function StudioPane({ sessionId: sid, ctx, kind, rewind, lead, chooseFork }) {
  const [error, report] = useState(''),
    [busy, setBusy] = useState(false),
    lock = useRef(false);
  const open = (id) => ctx.uiWorkspace.openSession(id);
  const run = async (action, extra = {}, navigate = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(action);
    report('');
    try {
      const branch = action === 'fork' && chooseFork ? await chooseFork({sessionId:sid,...extra}) : undefined;
      if (branch === null) return;
      const value = branch || await rpc('tools', {
        action,
        sessionId: sid,
        ...extra,
        ...(['archive', 'delete'].includes(action) && { confirm: sid }),
      });
      if (navigate && value?.id) open(value.id);
      return value;
    } catch (e) {
      report(e.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const quote = async (s, copy) => {
    try {
      const input = ctx.conversation.input.for(ctx.sessions.binding(sid).ctx);
      if (!copy && input.insertQuote(s)) {
        input.focus();
        return;
      }
      await navigator.clipboard.writeText(s);
      report('已复制');
    } catch (e) {
      report(e.message);
    }
  };
  const provider = ctx.sessions.list.getSnapshot().byId[sid]?.projectionValues?.agentConnectOrigin?.provider;
  const Body = Object.values(activityTabs).includes(kind)
    ? Activity : { 'ac-tasks': Tasks, 'ac-history': Transcript }[kind] || Details;
  return (
    <section className="ac-tools ac-pane">
      {error && (
        <div role="alert" onClick={() => report('')}>
          {error}
        </div>
      )}
      {busy === 'fork' && <p role="status">正在创建分叉…</p>}
      <fieldset disabled={!!busy}>
        <Body {...{ sid, ctx, kind, run, open, quote, provider, rewind }} canDispatch={kind === 'ac-tasks' && lead(sid).enabled} />
      </fieldset>
    </section>
  );
}

const tabs = [
  ['ac-tasks', '任务调度'],
  [activityTabs.plan, '执行进度'],
  [activityTabs.agent, 'Agent 详情'],
  [activityTabs.job, '任务详情'],
  ['ac-history', '记录与引用'],
  ['ac-handoff', 'Agent 接手'],
  ['ac-controls', '对话工具'],
];
function registerDispatch(ctx, lead) {
  const canMention = s => !!s.sessionId && lead(s.sessionId).enabled;
  let suggestions;
  const targets = async (session, signal) => {
    const sessionId = session.sessionId;
    if (!canMention(session)) return [];
    const { deviceId } = lead(sessionId);
    const key = JSON.stringify([sessionId, deviceId]);
    if (suggestions?.key !== key || suggestions.until < Date.now()) {
      const data = rpc('tools', { action: 'agentTargets', sessionId, deviceId }).catch(() => []);
      suggestions = { key, until: Date.now() + 2000, data };
    }
    const devices = await suggestions.data;
    if (signal?.aborted || !canMention(session) || deviceId !== lead(sessionId).deviceId) return [];
    return mentionOptions(devices.map(d => d.agent));
  };
  const pick = (sid, option) => {
    if (!lead(sid).enabled) return;
    const input = ctx.conversation.input.for(ctx.sessions.binding(sid).ctx);
    // DSH consumes /agent after onSelect resolves. Insert into the cleared span.
    setTimeout(() => { if (input.addReferences([mentionRef(option.label)])) input.focus(); }, 0);
  };
  ctx.effect(() => ctx.commandUi.register({
    name: 'agent', label: () => '调度远程 Agent', available: canMention,
    ui: { kind: 'popupSelect', searchMode: 'fuzzy-label', options: targets,
      onSelect: (option, session) => pick(session.sessionId, option) },
  }));
  ctx.inject(['inputTriggers'], scope => {
    scope.effect(() => scope.inputTriggers.registerSource({
      trigger: '@', name: 'ac-agent', order: 0.5, showGroupTitle: false,
      async candidates(session, { query, quoted, drilled, signal }) {
        if (!canMention(session) || quoted || drilled || query.includes('/')) return [];
        const options = await targets(session, signal).catch(() => []);
        return options.filter(o => o.label.toLowerCase().includes(query.toLowerCase())).map(o => ({
          name: o.label, description: o.detail, section: '远程 Agent', value: o.label,
        }));
      },
      onPick({ candidate }) {
        return { insert: mentionRef(candidate.name) };
      },
      codec: { clipboardText: ref => ref, serialize: async ref => ref },
    }));
  });
}

export function registerStudio(ctx, rewindState, lead, state) {
  featureScope(ctx, state, 'activity', scope => registerActivity(scope, (sid, field, item) => openPane(ctx, sid, activityTabs[field], { item: field === 'plan' ? undefined : item })));
  featureScope(ctx, state, 'dispatch', scope => registerDispatch(scope, lead));
  const imported = (session) => session.sessionId?.startsWith('agent-connect-');
  const available = s => !!s.sessionId;
  const commands = [
    ['history', '我的提问', 'ac-history', { mine: true }],
    ['rollback', '撤回消息', 'ac-history', { mine: true }],
    ['handoff', '交给其他 Agent 接手', 'ac-handoff'],
    ['tasks', '任务调度', 'ac-tasks'],
    ['progress', '执行进度', activityTabs.plan],
    ['agents', '后台 Agent', activityTabs.agent],
    ['jobs', '后台任务', activityTabs.job],
    ...[
      ['permissions', '权限与模式', 'permission'],
      ['plan', '计划模式', 'plan'],
      ['swarm', 'Agent 集群', 'swarm'],

      ['review', '代码审查', 'review'],
      ['mcp', 'MCP 服务', 'mcpStatus'],
      ['native', '远端会话工具', 'native'],
    ].map(([name, label, field]) => [name, label, 'ac-controls', { field }]),
  ];
  function optional(key, setup) {
    if (key) featureScope(ctx, state, key, setup);
    else setup(ctx);
  }
  const options = { 'ac-tasks': 'dispatch', 'ac-handoff': 'handoff', ...Object.fromEntries(Object.values(activityTabs).map(id => [id, 'activity'])) };
  for (const [name, label, kind, params] of commands) {
    const key = name === 'rollback' ? 'rewind' : name === 'history' ? 'history' : options[kind];
    optional(key, scope => {
      scope.effect(() => scope.commandUi.register({
        name: 'ac-' + name,
        label: () => label,
        available: name === 'tasks' ? available : name === 'rollback' ? s => rewindState(s.sessionId).getSnapshot() : imported,
        ui: { kind: 'action', run: (s) => openPane(ctx, s.sessionId, kind, params) },
      }));
    });
  }
  ctx.effect(() =>
    ctx.commandUi.register({
      name: 'ac-skills',
      label: () => '选择 Agent 技能',
      available: imported,
      ui: {
        kind: 'popupSelect',
        searchMode: 'fuzzy-label',
        async options(session, signal) {
          const caps = await rpc('tools', { action: 'capabilities', sessionId: session.sessionId }, signal);
          return (caps.skills || []).map((s) => ({ id: s.name, label: s.name, detail: s.description }));
        },
        onSelect: (option, s) =>
          openPane(ctx, s.sessionId, 'ac-controls', { field: 'skillName', skill: option.id }),
      },
    }),
  );
  ctx.effect(() => () => paneIntents.clear());
  for (const [kind, label] of tabs) {
    optional(options[kind], scope => {
      const id = 'agent-connect.' + kind;
      scope.effect(() =>
        scope.sidebarRightTabs.register({ id, kind, multiple: false, priority: 'extension', title: () => label }),
      );
      scope.slots.inject('sidebar.right.pane.tab', () =>
        scope.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: id,
            inject: (sessionId) => ({ sessionId }),
          },
          function Pane({ sessionId }) {
            const rewind = React.useSyncExternalStore(state.subscribe, () => enabled(state.getSnapshot(), 'rewind'));
            return <StudioPane key={sessionId} chooseFork={state.chooseFork} rewind={rewind && rewindState(sessionId)} {...{ sessionId, kind, ctx, lead }} />;
          },
        ),
      );
    });
  }
}
function DesktopPair({data,act,valid}) {
  const [target,pick]=useState('');
  const [write,allow]=useState(false);
  const [link,input]=useState('');
  const [copied,setCopied]=useState('');
  return <section className="ac-card ac-stack">
    <h3>电脑转发</h3>
    <p className="ac-muted">仅共享选中的本机 Agent 和它的会话。配对码仅交给自己的另一台电脑。</p>
    <select aria-label="共享本机 Agent" value={target} onChange={e=>{pick(e.target.value);allow(false);}}>
      <option value="">选择本机 Agent</option>
      {data.local?.map(d=><option value={d.id} key={d.id}>{d.name}</option>)}
    </select>
    <label><input type="checkbox" checked={write} onChange={e=>allow(e.target.checked)}/> 允许执行、读写文件和管理会话（含 toagent 派单）</label>
    <Button disabled={!target||!data.connected} onClick={()=>act('desktopPair',target,{write})}>生成电脑配对码</Button>
    {valid && data.link && data.desktop?.deviceId===target && data.desktop.write===write && <Button onClick={async()=>{await navigator.clipboard.writeText(data.link);setCopied(data.link);}}>{copied===data.link?'已复制':'复制一次性配对码'}</Button>}
    <h3>接入另一台电脑</h3>
    <input type="password" autoComplete="off" placeholder="粘贴电脑配对码" aria-label="电脑配对码" value={link} onChange={e=>input(e.target.value)}/>
    <Button disabled={!link.trim()} onClick={async()=>{if(await act('desktopAdd',undefined,{link})) input('');}}>连接电脑</Button>
    {data.desktops?.map(d=><div className="ac-capt" key={d.id}>
      <span>{d.label} · {d.error || (d.online?(d.write?'可执行':'仅浏览'):'未连接')}</span>
      <Button size="sm" variant="ghost" onClick={()=>act('desktopRemove',d.id)}>移除</Button>
    </div>)}
  </section>;
}
function Phone({ run }) {
  const q = useTool(undefined, 'phoneState', {}, (d) =>
    d.desktops?.length ? 3500 : d.enabled ? (d.connected && (d.image || d.devices?.length) ? 3500 : 1100) : 0,
  );
  const d = q.data,
    started = useRef(false),
    requested = useRef(false);
  const devices = d?.devices || [];
  const needsPairing = devices.some(v => v.needsPairing);
  const [expired, setExpired] = useState(null);
  const expiry = d?.expiresAt;
  useEffect(() => {
    if (!expiry) return;
    const timer = setTimeout(() => setExpired(expiry), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [expiry]);
  const qr = d?.image && expiry && expiry !== expired;
  const { load } = q;
  const act = useCallback(async (op, deviceId, extra) => {
    if (op === 'enable') requested.current = false;
    if (op === 'pair') requested.current = true;
    if (await run('phone', { op, deviceId, ...extra })) {await load({}, true);return true;}
  }, [run, load]);
  // Opening this tab is the setup gesture. Respect an explicit pause and
  // never rotate an existing QR. Pre-ac2 devices have no pairing secret.
  useEffect(() => {
    if (!d || q.busy || q.error) return;
    if (!started.current && !d.enabled && !d.paused && !d.status) {
      started.current = true;
      void act('enable');
    } else if (
      d.enabled &&
      d.connected &&
      Array.isArray(d.devices) &&
      d.devices.every(v => v.needsPairing) &&
      !d.image && !d.link &&
      !requested.current
    ) {
      requested.current = true;
      void act('pair');
    }
  }, [d, q.busy, q.error, act]);
  if (!d) return <Status {...q} />;
  return (
    <div className="ac-stack ac-phone">
      <Status {...q} />
      {!d.enabled && !d.paused && d.status && <span role="alert">{d.status}</span>}
      <DesktopPair data={d} act={act} valid={expiry && expiry!==expired}/>
      <section className="ac-card ac-pair">
        {qr && (
          <div className="ac-qr">
            <img width="160" height="160" alt="手机配对二维码" src={'data:image/png;base64,' + d.image} />
          </div>
        )}
        <div className="ac-pair-info">
          <h3>
            {qr
              ? '用手机 App 扫码配对'
              : d.paused
                ? '已停用手机连接'
                : devices.length
                  ? (needsPairing ? '部分手机需要重新配对' : '手机已配对')
                  : d.image
                    ? '二维码已过期'
                    : '连接手机'}
          </h3>
          <p className="ac-muted">
            {qr
              ? '用新版手机 App 扫码建立端到端加密连接。旧版配对需要重新扫码，请勿分享二维码。'
              : d.paused
                ? '启用后可恢复已配对手机的访问。'
                : d.enabled && !d.connected
                  ? d.status || '正在连接…'
                  : devices.length
                    ? (needsPairing ? '请用新版 App 重新扫码，连接成功后可移除旧设备记录。' : '已配对的手机可以在这台 Mac 在线时继续对话。')
                    : '用 Agento 手机 App 扫码，通过中转服务连接这台 Mac。'}
          </p>
          {qr && (
            <div className="ac-caption">
              一次有效 ·{' '}
              {new Date(d.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}{' '}
              前可用
            </div>
          )}
          <div className="ac-actions">
            {d.enabled ? (
              <Button disabled={!d.connected} variant="ghost" size="sm" onClick={() => act('pair')}>
                {qr ? '重置二维码' : needsPairing ? '重新配对' : devices.length ? '配对另一台手机' : '生成二维码'}
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => act('enable')}>
                {d.paused ? '启用手机连接' : '重新连接'}
              </Button>
            )}
          </div>
        </div>
      </section>
      {devices.length > 0 && (
        <div className="ac-card ac-list ac-tools">
          {devices.map((v) => (
            <div className="ac-line" key={v.id}>
              <span className="ac-main ac-name">{v.name}</span>
              <span className="ac-muted">{v.needsPairing ? '需重新扫码' : v.online ? '在线' : '离线'}</span>
              <Confirm label="移除" onConfirm={() => act('revoke', v.id)} />
            </div>
          ))}
        </div>
      )}
      {d.enabled && (
        <div className="ac-tools ac-pause">
          <Confirm label="停用手机连接" onConfirm={() => act('disable')} />
        </div>
      )}
    </div>
  );
}

function Access({ run }) {
  const q = useTool(undefined, 'access'),
    d = q.data;
  if (!d) return <Status {...q} />;
  return (<>
    {!!d.kimi?.length && <section className="ac-stack">
      <strong>Kimi Code 调度</strong>
      <small>仅在需要用 Kimi 发起 @Agent 时启用。主机上的所有会话都会看到此 MCP，只有在这里点名的当轮可以调度。接收任务无需启用。</small>
      {d.kimi.map(dev => <div className="ac-bar" key={dev.id}>
        <span>{dev.name}</span>
        {dev.online ? <Confirm label={dev.enabled ? '移除 MCP' : '验证并启用 MCP'}
          onConfirm={async () => {
            if (await run('kimiSetup', { deviceId: dev.id, op: dev.enabled ? 'remove' : 'install' })) {
              window.dispatchEvent(new Event('ac-mcp-changed'));
              await q.load();
            }
          }} /> : <small>离线</small>}
      </div>)}
    </section>}
    <form
      className="ac-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        if (
          await run('accessSave', {
            enabled: f.has('enabled'),
            tasks: f.has('tasks'),
          })
        )
          await q.load();
      }}
    >
      <strong>外部 MCP 接入</strong>
      <label>
        <input type="checkbox" name="enabled" defaultChecked={d.ai?.enabled} />
        允许外部 MCP 客户端读取设备、项目和对话
      </label>
      <label>
        <input type="checkbox" name="tasks" defaultChecked={d.tasksAllowed} />
        允许外部 MCP 创建任务
      </label>
      <div className="ac-bar">
        <button>保存权限</button>
        {d.ai?.enabled && (
          <button type="button" onClick={() => run('mcpCopy')}>
            复制含密钥的 MCP 配置
          </button>
        )}
      </div>
    </form>
  </>);
}
export function ConnectionOptions({ page }) {
  const [note, show] = useState(''),
    [busy, set] = useState(false);
  const run = async (action, extra) => {
    if (busy) return;
    set(true);
    show('');
    try {
      await rpc('tools', { action, ...extra });
      if (action !== 'phone') show(action === 'mcpCopy' ? '已复制，请妥善保管' : '已保存');
      return true;
    } catch (e) {
      show(e.message);
    } finally {
      set(false);
    }
  };
  const Body = page === 'phone' ? Phone : Access;
  return (
    <section className="ac-advanced">
      <fieldset disabled={busy} className={page === 'access' ? 'ac-tools ac-card ac-form' : ''}>
        <Body key={page} run={run} />
      </fieldset>
      {note && (
        <div role="status" className="ac-muted">
          {note}
        </div>
      )}
    </section>
  );
}
export function Trends({ data, refresh }) {
  const [note, set] = useState('');
  const days = data.days?.slice(-30) || [],
    peak = Math.max(1, ...days.map((d) => d.total));
  return (
    <div className="ac-tools">
      {data.estimate && (
        <div>
          估算费用 {data.estimate} · 已计价 {data.priced.toLocaleString()} Token
        </div>
      )}
      {!!days.length && (
        <>
          <strong>每日用量 · 最近 {days.length} 天</strong>
          <div className="ac-days">
            {days.map((d) => (
              <i
                key={d.date}
                style={{ height: Math.max(2, (d.total / peak) * 100) + '%' }}
                title={new Date(d.date * 1000).toLocaleDateString() + ' · ' + d.total.toLocaleString()}
              />
            ))}
          </div>
          <div className="ac-bar">
            <small>{new Date(days[0].date * 1000).toLocaleDateString()}</small>
            <small>{new Date(days.at(-1).date * 1000).toLocaleDateString()}</small>
          </div>
        </>
      )}
      {[
        ['channels', '渠道'],
        ['models', '模型'],
      ].map(
        ([k, name]) =>
          !!data[k]?.length && (
            <details key={k}>
              <summary>按{name}统计</summary>
              {data[k].map((v) => (
                <div className="ac-bar" key={v.name}>
                  <span>{v.name}</span>
                  <small>
                    {v.total.toLocaleString()} {v.estimate}
                  </small>
                </div>
              ))}
            </details>
          ),
      )}
      {!!data.mappings?.length && (
        <details>
          <summary>模型计价映射</summary>
          {data.mappings.map(({ key, value }) => (
            <form
              key={key}
              className="ac-bar"
              onSubmit={async (e) => {
                e.preventDefault();
                const pos = key.indexOf('|');
                try {
                  await rpc('tools', {
                    action: 'mapModel',
                    provider: key.slice(0, pos),
                    raw: key.slice(pos + 1),
                    target: new FormData(e.currentTarget).get('target').trim(),
                  });
                  set('已更新');
                  await refresh();
                } catch (e) {
                  set(e.message);
                }
              }}
            >
              <small>{key}</small>
              <input name="target" placeholder="计价模型，留空重置" defaultValue={value} />
              <button>保存</button>
            </form>
          ))}
          <div role="status">{note}</div>
        </details>
      )}
    </div>
  );
}

import { agentProfile } from '@agento/core/agent-profiles';
import React, { useState } from 'react';

export function Authorize({ run, sid, name }) {
  const [flow, set] = useState();
  const submit = async (op) => {
    const value = await run('native', { op, confirm: sid, id: flow?.flow || name });
    if (value) set(op === 'oauth' ? value : op === 'authComplete' ? { authorized: true } : undefined);
  };
  if (flow?.authorized) return <small>已授权，刷新服务列表查看</small>;
  if (!flow) return <button onClick={() => submit('oauth')}>授权</button>;
  return (
    <div className="ac-bar">
      <a href={flow.url} target="_blank" rel="noopener noreferrer">
        前往授权
      </a>
      {flow.flow && (
        <>
          <button onClick={() => submit('authComplete')}>已完成</button>
          <button onClick={() => submit('authCancel')}>取消</button>
        </>
      )}
    </div>
  );
}

const labels = {
  queue: '排队消息',
  wait: '运行状态',
  items: '上下文明细',
  context: '上下文用量',
  workflow:'工作流',
  usage:'会话用量', dailyUsage:'今日用量',
  branches:'会话分支',
  artifacts:'会话产物',
  changes: '文件历史',
  search: '搜索本设备',
  occurrences: '搜索本对话',
  timeline: '事件回放',
  realtime: '实时记录',
  voices: '可用语音',
  attachments: '关联附件',
  plugins: '插件',
};
const roles = {
  user: '用户',
  assistant: '助手',
  system: '系统',
  tool: '工具',
  definition: '工具定义',
  reminder: '提醒',
};
const events = {
  turnStarted: '开始',
  turnCompleted: '结束',
  turnEnded: '结束',
  itemStarted: '开始处理',
  itemCompleted: '处理完成',
  agentMessage: '回复',
  userMessage: '提问',
  plan: '计划',
  commandExecution: '命令',
  fileChange: '文件变更',
  reasoning: '思考',
};
const outcomes = { completed: '已完成', interrupted: '已中断', failed: '执行失败' };
const worktreeActions = {
  running: [['cancelWorktree', '停止准备工作树']],
  failed: [
    ['retryWorktree', '重试准备'],
    ['useLocal', '使用原目录'],
  ],
  stopped: [
    ['retryWorktree', '重试准备'],
    ['useLocal', '使用原目录'],
  ],
};
function Summary({ info }) {
  if (!info?.tokens) return null;
  return (
    <>
      <strong>
        {info.model} · {info.estimated?'约 ':''}{info.tokens.used?.toLocaleString()} / {info.tokens.max?.toLocaleString()||'未知'} tokens
      </strong>
      {info.groups?.map((g) => (
        <div key={g.role} className="ac-bar">
          <span>
            {roles[g.role] || g.role}{g.count!=null?' · '+g.count:''}
          </span>
          {g.tokens.toLocaleString()}
        </div>
      ))}
    </>
  );
}

export function NativePanel({ sid, cap, run, Confirm, openSession, insert }) {
  const codex = agentProfile(cap).protocol === 'codex';
  const [discovered, available] = useState();
  const actions = discovered || cap.nativeActions || [];
  const [open, expand] = useState(false),
    [op, select] = useState(''),
    [result, show] = useState(),
    [message, notify] = useState('');
  const [turn, setTurn] = useState(cap.turnNumbers?.[0]),
    [text, input] = useState(''),
    [file, preview] = useState();
  if (!codex && !actions.length) return null;
  const searching = (key) => key === 'search' || key === 'occurrences';
  const call = (op, args) => run('native', { op, ...args });
  async function toggle() {
    if (!open && codex && !actions.length) {
      const value = await call('discover');
      if (!value) return;
      available(value.actions);
    }
    expand(!open);
  }
  async function read(next, args = {}) {
    select(next);
    notify('');
    preview(null);
    show(null);
    if (searching(next) && !text.trim()) return;
    const value = await call(next, {
      ...(searching(next) && { text }),
      ...(next === 'changes' && { turn }),
      ...args,
    });
    if (value) show(value);
  }
  const change = async (action, args = {}) => {
    if (await call(action, { confirm: sid, ...args })) {
      await read(op);
      notify('远端已接收');
    }
  };
  const can = (a) => actions.includes(a);
  const wt = result?.worktree;
  const turns = [...new Set(cap.turnNumbers || [])];
  return (
    <article>
      <button data-ac-field="native" aria-expanded={open} onClick={toggle}>
        远端会话工具 {open ? '−' : '＋'}
      </button>
      {open && (
        <>
          <div className="ac-bar">
            {Object.entries(labels)
              .filter(([key]) => can(key) && !(key === 'changes' && !turns.length))
              .map(([key, name]) => (
                <button key={key} aria-pressed={key === op} onClick={() => read(key)}>
                  {name}
                </button>
              ))}
          </div>
          {!actions.length && <small>这台设备没有提供额外的会话工具</small>}
          {op==='workflow' && result && <div className="ac-bar">
            <span>{!result.available?'当前会话未开放工作流':result.enabled?'工作流已开启':'工作流已关闭'}</span>
            {result.available && can(result.enabled?'disableWorkflow':'enableWorkflow') &&
              <button onClick={()=>change(result.enabled?'disableWorkflow':'enableWorkflow')}>{result.enabled?'关闭':'开启'}</button>}
          </div>}
          {cap.proposal && codex && (
            <Confirm
              label="生成计划执行提示"
              onConfirm={async () => {
                const value = await call('approvedPlan', { id: cap.proposal, confirm: sid });
                if (value?.prompt) await insert(value.prompt);
              }}
            />
          )}
          {searching(op) && (
            <div className="ac-bar">
              <input
                type="search"
                aria-label="搜索远程消息"
                placeholder="搜索远程消息"
                value={text}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void read(op);
                }}
                onChange={(e) => {
                  input(e.target.value);
                  show(null);
                }}
              />
              <button disabled={!text.trim()} onClick={() => read(op)}>
                查找
              </button>
            </div>
          )}
          {op === 'changes' && (
            <select
              aria-label="文件历史轮次"
              value={turn}
              onChange={(e) => {
                const turn = Number(e.target.value);
                setTurn(turn);
                read('changes', { turn });
              }}
            >
              {turns.map((n) => (
                <option value={n} key={n}>
                  第 {n + 1} 轮
                </option>
              ))}
            </select>
          )}
          {message && <small role="status">{message}</small>}
          {op === 'wait' && result && (
            <>
              <div className="ac-bar">
                <strong>{result.running ? '执行中' : outcomes[result.outcome] || '空闲'}</strong>
                {result.pending > 0 && <small>有 {result.pending} 项待处理</small>}
                {result.running && <button onClick={() => read(op, { timeout: 10000 })}>等待 10 秒</button>}
                {!result.running && !result.pending && (
                  <>
                    {can('continue') && ['interrupted', 'failed'].includes(result.outcome) && cap.latest && (
                      <Confirm label="继续上轮" onConfirm={() => change('continue', { id: cap.latest })} />
                    )}
                    {can('reload') && <Confirm label="重新加载远端会话" onConfirm={() => change('reload')} />}
                  </>
                )}
              </div>
              {wt && (
                <div className="ac-bar">
                  <span>工作树 · {wt.branch || wt.setup}</span>
                  {(wt.missing
                    ? [['recreateWorktree', '重新创建工作树']]
                    : worktreeActions[wt.setup] || []
                  ).map(([a, l]) => can(a) && <Confirm key={a} label={l} onConfirm={() => change(a)} />)}
                </div>
              )}
            </>
          )}
          {['usage','dailyUsage'].includes(op) && result && <div>{result.model && result.model + ' · '}输入 {result.input??'—'} · 输出 {result.output??'—'}
            {result.cached != null && ' · 缓存命中 ' + result.cached}
            {result.reasoning != null && ' · 推理 ' + result.reasoning}
            {result.calls != null && ' · 共 ' + result.calls + ' 次调用'}
            {result.runs != null && ' · 共 ' + result.runs + ' 轮'}</div>}
          <Summary info={op === 'context' ? result : result?.summary} />
          {!!result?.tools?.length && (
            <details>
              <summary>工具定义 · {result.tools.length}</summary>
              {result.tools.map((t, i) => (
                <small key={i}>
                  {t.name} · {t.tokens} tokens
                </small>
              ))}
            </details>
          )}
          {result?.changes?.map((f) => (
            <div key={f.path}>
              <strong>{f.path}</strong>
              <div className="ac-bar">
                <small>
                  +{f.additions} −{f.deletions}
                </small>
                {can('file') &&
                  !f.binary &&
                  !f.oversize &&
                  ['start', 'end'].map((phase) => (
                    <button
                      key={phase}
                      onClick={async () => {
                        const v = await call('file', { path: f.path, phase, turn });
                        if (v)
                          preview({ path: f.path, content: v.content?.content ?? '此版本没有可显示的内容' });
                      }}
                    >
                      {phase === 'start' ? '修改前' : '修改后'}
                    </button>
                  ))}
              </div>
              {file?.path === f.path && (
                <pre style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{file.content}</pre>
              )}
            </div>
          ))}
          {(result?.changes?.length === 0 || result?.rows?.length === 0) && (
            <small>{result.recorded === false ? '本轮没有文件快照' : '暂无记录'}</small>
          )}
          {result?.rows?.map((r, i) => {
            const move = (changeTo) =>
              change('queueChange', { id: r.itemId, confirm: r.itemId, change: changeTo });
            return (
              <article key={r.itemId || i}>
                <div className="ac-bar">
                  <strong>{r.name || roles[r.role] || r.role || events[r.type] || r.type}</strong>
                  <small>
                    {[
                      r.tokens != null && r.tokens + ' tokens',
                      r.enabled != null && (r.enabled ? '已启用' : '未启用'),
                      r.turn && '轮次 ' + r.turn.slice(0, 8),
                      r.createdAt && new Date(r.createdAt * 1000).toLocaleString(),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
                {r.text || r.preview || r.description || (op === 'queue' ? '[附件]' : null)}
                {op==='artifacts'&&r.download&&<button onClick={async()=>{
                  const result=await call('artifactBytes',{id:r.id});
                  if(!result?.dataBase64)return;
                  const bytes=Uint8Array.from(atob(result.dataBase64),x=>x.charCodeAt(0));
                  const link=document.createElement('a');
                  link.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
                  link.download=r.name.replace(/[\\/]/g,'_');
                  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
                }}>下载</button>}
                {op === 'search' && <button onClick={() => openSession(r.id)}>打开对话</button>}
                {op === 'queue' && (
                  <div className="ac-bar">
                    {codex && !result.hasMore && (
                      <>
                        <button disabled={!i} onClick={() => move('up')}>
                          上移
                        </button>
                        <button disabled={i === result.rows.length - 1} onClick={() => move('down')}>
                          下移
                        </button>
                      </>
                    )}
                    {codex && result.canStart && <Confirm label="立即开始" onConfirm={() => move('start')} />}
                    {can('promote') && <Confirm label="追加到本轮" onConfirm={() => move('steer')} />}
                    {(codex || can('remove')) && <Confirm label="移除" onConfirm={() => move('remove')} />}
                  </div>
                )}
              </article>
            );
          })}
          {result?.cursor && <button onClick={() => read(op, { cursor: result.cursor })}>下一页</button>}
        </>
      )}
    </article>
  );
}

import { RemoteBoard } from './remote-board.jsx';
import React, { useState, useEffect, useCallback } from 'react';
import { Workflow, RefreshCw, Plus, Clock3 } from 'lucide-react';

export function Automation({ rpc, Rules, data, run, ctx }) {
  const [hosts, setHosts] = useState([]),
    [peer, setPeer] = useState(''),
    [note, warn] = useState('');
  const [refresh, reload] = useState(0),
    [editor, edit] = useState(null);
  useEffect(() => {
    let live = true;
    rpc('manageAutomation', { operation: 'hosts' })
      .then((rows) => {
        if (live) {
          setHosts(rows);
          warn('');
        }
      })
      .catch((e) => {
        if (live) warn(e.message);
      });
    return () => {
      live = false;
    };
  }, [rpc, refresh]);
  const connected = hosts.find((d) => d.id === peer);
  const unavailable = peer && (!connected?.online || !connected.automation);
  const schedulesOnly = !!connected?.schedulesOnly;
  return (
    <>
      <h2>
        <Workflow size={20} /> {editor ? (editor.item ? '编辑规则' : '新建规则') : '自动处理'}
      </h2>
      {editor ? (
        <div className="kb-line kb-scope">
          <button onClick={() => edit(null)}>返回规则列表</button>
          <small>{connected?.label || '本机 DSH'}</small>
        </div>
      ) : (
        <div className="kb-line kb-scope">
          <select aria-label="管理电脑" value={peer} onChange={(e) => setPeer(e.target.value)}>
            <option value="">本机 DSH</option>
            {hosts.map((d) => (
              <option value={d.id} key={d.id} disabled={!d.online || !d.automation}>
                {d.label} · {d.online ? (d.automation ? '远程' : '未授权') : '离线'}
              </option>
            ))}
          </select>
          <button aria-label="刷新自动化" onClick={() => reload((n) => n + 1)}>
            <RefreshCw size={15} />
          </button>
          <button
            className="kb-major"
            disabled={!!unavailable}
            onClick={() => edit({ trigger: schedulesOnly ? 'time' : 'task' })}
          >
            <Plus size={16} />
            新建规则
          </button>
        </div>
      )}
      {note && <small>{note}</small>}
      {peer && connected?.board && !editor && !unavailable && <RemoteBoard key={peer+refresh} rpc={rpc} peer={peer} />}
      {unavailable ? (
        <p>该电脑离线或已撤销授权</p>
      ) : (
        <Scoped
          key={JSON.stringify([peer, refresh])}
          {...{ peer, data, rpc, run, Rules, ctx, editor, edit, schedulesOnly }}
        />
      )}
    </>
  );
}

// Both triggers share a rule editor and list. Keep execution in the owning
// service so DSH history and task matching priority remain intact.
function Scoped({ peer, data, rpc, run, Rules, ctx, editor, edit, schedulesOnly }) {
  const [remote, save] = useState(),
    [timers, update] = useState(),
    [offset, page] = useState(0);
  const [taskError, taskFail] = useState(''),
    [timerError, timerFail] = useState('');
  const request = useCallback(
    (operation, input = {}) =>
      rpc('manageAutomation', {
        peer,
        operation,
        input,
      }),
    [rpc, peer],
  );
  const loadTasks = useCallback(async () => {
    if (!peer || schedulesOnly) return;
    const result = await request('rules');
    save({ ...result, cards: [] });
    taskFail('');
  }, [request, peer, schedulesOnly]);
  const loadTimers = useCallback(async () => {
    const result = await request('schedules', { offset });
    if (offset && !result.items.length) {
      page(Math.max(0, offset - 100));
      return;
    }
    update(result);
    timerFail('');
  }, [request, offset]);
  useEffect(() => {
    void Promise.resolve()
      .then(loadTasks)
      .catch((e) => taskFail(e.message));
  }, [loadTasks]);
  useEffect(() => {
    void Promise.resolve()
      .then(loadTimers)
      .catch((e) => timerFail(e.message));
  }, [loadTimers]);
  const apply = (load) => (fn) =>
    run(async () => {
      await fn();
      await load();
    });
  const board = peer ? remote : data;
  const close = () => edit(null);
  const requestRule = useCallback(
    (operation, input = {}) => request(operation, { ...input, revision: input.revision ?? remote?.revision }),
    [request, remote?.revision],
  );
  const options = { peer, ctx, close, data: board, request: peer ? requestRule : rpc, run: apply(loadTasks) };
  if (editor)
    return (
      <>
        <label>
          触发方式
          <select
            value={editor.trigger}
            disabled={!!editor.item || schedulesOnly}
            onChange={(e) => edit({ trigger: e.target.value })}
          >
            {!schedulesOnly && <option value="task">收到新任务时 · 按来源和条件匹配</option>}
            <option value="time">按时间 · 定时执行</option>
          </select>
        </label>
        {editor.trigger === 'time' ? (
          timerError ? (
            <p>{timerError}</p>
          ) : (
            <ScheduleForm item={editor.item || {}} close={close} request={request} run={apply(loadTimers)} />
          )
        ) : board ? (
          <Rules {...options} editing={editor.item || true} />
        ) : (
          <p>{taskError || '正在读取任务规则…'}</p>
        )}
      </>
    );
  return (
    <>
      {schedulesOnly && <small>DSH Web 直连仅支持按时间触发。电脑配对后还可管理任务匹配规则。</small>}
      {!schedulesOnly &&
        (board ? (
          <Rules {...options} edit={(item) => edit({ trigger: 'task', item })} />
        ) : (
          <small>{taskError || '正在读取任务规则…'}</small>
        ))}
      {timers ? (
        <Schedules
          snapshot={timers}
          {...{ request, offset }}
          edit={(item) => edit({ trigger: 'time', item })}
          page={(n) => {
            update(null);
            page(n);
          }}
          run={apply(loadTimers)}
        />
      ) : (
        <small>{timerError || '正在读取定时规则…'}</small>
      )}
      {(schedulesOnly || (board && !board.rules?.length)) && timers?.total === 0 && (
        <p className="kb-no-rules">
          暂无规则。新建规则后，可按{schedulesOnly ? '时间' : '任务条件或时间'}自动执行。
        </p>
      )}
    </>
  );
}

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
function frequency(s) {
  if (s.kind === 'daily') return '每天 ' + s.time.slice(0, 5);
  if (s.kind === 'weekly')
    return '每周' + s.weekdays.map((day) => weekdays[day - 1]).join('、') + ' ' + s.time.slice(0, 5);
  if (s.kind === 'every')
    return s.everySeconds % 60 ? '每 ' + s.everySeconds + ' 秒' : '每 ' + s.everySeconds / 60 + ' 分钟';
  if (s.kind === 'cron') return 'Cron ' + s.expression;
  return '仅一次';
}

function Schedules({ snapshot, request, run, offset, page, edit }) {
  const [confirm, ask] = useState(''),
    [message, note] = useState('');
  function act(s, operation, patch) {
    run(async () => {
      const result = await request(operation, { id: s.id, expectedUpdatedAt: s.updatedAt ?? null, patch });
      ask('');
      note(
        result?.code === 'schedule_execution_pending'
          ? '已有一次运行正在处理'
          : operation === 'runSchedule'
            ? '已提交运行'
            : '已保存',
      );
    });
  }
  return (
    <>
      {message && <small role="status">{message}</small>}
      {snapshot.items.map((s) => (
        <div className="kb-group kb-timer" key={s.id}>
          <div className="kb-line">
            <span className="kb-trigger">
              <Clock3 size={14} />
              定时
            </span>
            <strong>{s.title}</strong>
            <small>{{ active: '已启用', paused: '已暂停', ended: '已结束' }[s.status]}</small>
          </div>
          <div className="kb-timer-prompt">{s.prompt}</div>
          <small>
            {frequency(s)} · {s.status === 'active' ? '下次运行 · ' : ''}
            {new Date(s.scheduledAt).toLocaleString(undefined, { timeZone: s.timeZone })} ·{' '}
            {s.timeZone || '本地显示'}
          </small>
          <div className="kb-line">
            {confirm === s.id ? (
              <>
                <span>同时删除执行记录？</span>
                <button onClick={() => ask('')}>取消</button>
                <button onClick={() => act(s, 'deleteSchedule')}>确认删除</button>
              </>
            ) : (
              <>
                <button onClick={() => edit(s)}>编辑</button>
                {s.status !== 'ended' && (
                  <button onClick={() => act(s, 'editSchedule', { active: s.status !== 'active' })}>
                    {s.status === 'active' ? '暂停' : '恢复'}
                  </button>
                )}
                <button disabled={!!s.executionActive} onClick={() => act(s, 'runSchedule')}>
                  立即运行
                </button>
                <button onClick={() => ask(s.id)}>删除</button>
              </>
            )}
          </div>
        </div>
      ))}
      {(offset > 0 || snapshot.total > offset + snapshot.shown) && (
        <div className="kb-line">
          <button disabled={!offset} onClick={() => page(offset - 100)}>
            上一页
          </button>
          <button disabled={snapshot.total <= offset + snapshot.shown} onClick={() => page(offset + 100)}>
            下一页
          </button>
        </div>
      )}
    </>
  );
}
function ScheduleForm({ item, close, request, run }) {
  const [kind, setKind] = useState(item.id ? 'keep' : 'daily');
  const [days, setDays] = useState(item.weekdays || [1, 2, 3, 4, 5]);
  const [target, choose] = useState(item.id ? 'keep' : 'new_once');
  const submit = (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    const patch = { title: f.title.trim(), prompt: f.prompt.trim() };
    if (!patch.title || !patch.prompt)
      return run(() => {
        throw Error('请填写名称和执行内容');
      });
    if (kind === 'weekly')
      patch.timing = { kind, weekly: { time: f.time + ':00', time_zone: f.zone, weekdays: days } };
    if (kind === 'every') patch.timing = { kind, every_seconds: Number(f.minutes) * 60 };
    if (kind === 'daily') patch.timing = { kind, daily: { time: f.time + ':00', time_zone: f.zone } };
    if (kind === 'cron') patch.timing = { kind, cron: { expression: f.expression, time_zone: f.zone } };
    if (kind === 'at') patch.timing = { kind, at: new Date(f.at).toISOString() };
    if (target !== 'keep')
      patch.target =
        target === 'session'
          ? { kind: target, sessionId: f.sid.trim() }
          : { kind: target, ...(f.cwd.trim() && { create: { cwd: f.cwd.trim() } }) };
    run(async () => {
      if (item.id)
        await request('editSchedule', { id: item.id, expectedUpdatedAt: item.updatedAt ?? null, patch });
      else await request('createSchedule', patch);
      close();
    });
  };
  return (
    <form className="kb-schedule-form" onSubmit={submit}>
      <label>
        名称
        <input required maxLength={120} name="title" defaultValue={item.title} />
      </label>
      <label className="kb-instructions">
        <strong>执行内容</strong>
        <textarea
          required
          rows={4}
          name="prompt"
          placeholder="例如，检查过去 24 小时的代码改动，列出风险和待办事项。"
          defaultValue={item.prompt}
        />
      </label>
      <div className="kb-timing">
        <label>
          运行时间
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {item.id && (
              <option value="keep">保持原计划 · {new Date(item.scheduledAt).toLocaleString()}</option>
            )}
            <option value="daily">每天</option>
            <option value="weekly">每周</option>
            <option value="every">固定间隔</option>
            <option value="at">仅一次</option>
            <option value="cron">Cron 表达式</option>
          </select>
        </label>
        {(kind === 'daily' || kind === 'weekly') && (
          <label>
            时间
            <input type="time" name="time" required defaultValue={item.time?.slice(0, 5) || '09:00'} />
          </label>
        )}
        {kind === 'every' && (
          <label>
            间隔（分钟）
            <input
              type="number"
              min="1"
              name="minutes"
              defaultValue={item.everySeconds ? item.everySeconds / 60 : 60}
              required
            />
          </label>
        )}
        {kind === 'at' && (
          <label>
            本机时间
            <input type="datetime-local" required name="at" />
          </label>
        )}
        {kind === 'cron' && (
          <label>
            分 时 日 月 星期
            <input name="expression" required defaultValue={item.expression || '0 9 * * 1-5'} />
          </label>
        )}
        {['daily', 'weekly', 'cron'].includes(kind) && (
          <label>
            时区
            <input
              required
              name="zone"
              defaultValue={item.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone}
            />
          </label>
        )}
      </div>
      {kind === 'weekly' && (
        <div className="kb-week" role="group" aria-label="选择星期">
          {weekdays.map((d, i) => (
            <button
              type="button"
              key={d}
              aria-pressed={days.includes(i + 1)}
              onClick={() =>
                setDays(days.includes(i + 1) ? days.filter((day) => day !== i + 1) : [...days, i + 1].sort())
              }
            >
              周{d}
            </button>
          ))}
        </div>
      )}
      <label>
        执行会话
        <select value={target} onChange={(e) => choose(e.target.value)}>
          {item.id && <option value="keep">保持当前会话设置</option>}
          <option value="new_once">首次新建，后续复用</option>
          <option value="new">每次新建</option>
          <option value="session">指定已有会话</option>
        </select>
      </label>
      {target !== 'keep' &&
        (target === 'session' ? (
          <label>
            目标电脑的 DSH 会话 ID
            <input name="sid" required defaultValue={item.target?.sessionId} />
          </label>
        ) : (
          <label>
            目标电脑上的工作目录
            <input name="cwd" placeholder="留空使用默认目录" defaultValue={item.target?.create?.cwd} />
          </label>
        ))}
      <footer>
        <button type="button" onClick={close}>
          取消
        </button>
        <button className="kb-major" type="submit" disabled={kind === 'weekly' && !days.length}>
          {item.id ? '保存修改' : '启用规则'}
        </button>
      </footer>
    </form>
  );
}

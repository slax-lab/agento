import React, { useCallback, useEffect, useState } from 'react';
import { labels, stages } from './stages.mjs';

// The tasks linked to the open conversation, with the owner's own controls.
// Nothing here changes a stage or sends to Feishu without a click.
function Reply({ c, rpc, run, outgoing }) {
  const [text, setText] = useState(() => Array.from(c.agentReply.text).slice(0, 1500).join(''));
  const target = ['message', 'personal'].includes(c.source?.kind)
    ? '回复原消息'
    : c.source?.kind === 'task' || c.feishuTask
      ? '发表任务评论'
      : '';
  const sent = outgoing?.find((x) => x.card === c.id);
  if (!target)
    return (
      <details>
        <summary>Agent 结论</summary>
        <p className="kb-pane-text">{c.agentReply.text}</p>
      </details>
    );
  return (
    <details open>
      <summary>Agent 已回复 · 回复草稿</summary>
      <textarea rows={5} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="kb-line">
        <button
          disabled={!text.trim() || ['waiting', 'sending'].includes(sent?.status)}
          onClick={() => run(() => rpc('sendReply', { id: c.id, rev: c.rev, text }))}
        >
          {target}
        </button>
        {sent && (
          <small>
            {{ waiting: '排队发送', sending: '发送中', sent: '已发送', error: '发送失败', check: '请核对' }[sent.status]}
          </small>
        )}
      </div>
    </details>
  );
}

export function SessionTasks({ sessionId, rpc, openBoard }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [pick, setPick] = useState('');
  const load = useCallback(
    () =>
      rpc('sessionTasks', { sessionId })
        .then((x) => {
          setData(x);
          setError('');
        })
        .catch((e) => setError(e.message)),
    [rpc, sessionId],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [load]);
  const run = async (fn) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      await load();
    }
  };
  if (!sessionId) return <div className="kb kb-pane"><p>请先打开一个对话。</p></div>;
  if (!data) return <div className="kb kb-pane"><p>{error || '正在读取任务…'}</p></div>;
  return (
    <div className="kb kb-pane">
      <fieldset disabled={busy}>
        {data.cards.length ? (
          data.cards.map((c) => (
            <section key={c.id} className="kb-pane-card">
              <div className="kb-line">
                <b>
                  K-{c.id} · {c.title}
                </b>
              </div>
              <div className="kb-line">
                <select
                  aria-label="任务状态"
                  value={c.stage}
                  disabled={!!c.run?.live}
                  onChange={(e) => run(() => rpc('move', { id: c.id, rev: c.rev, stage: e.target.value }))}
                >
                  {stages.map((s, i) => (
                    <option key={s} value={s}>
                      {labels[i]}
                    </option>
                  ))}
                </select>
                {c.run?.live && <small>{c.run.status}</small>}
                {c.watch?.busy && <small>对话处理中</small>}
                <button onClick={() => openBoard(c)}>在看板打开</button>
              </div>
              {(c.source?.name || c.feishuTask) && (
                <small>{[c.source?.name, c.feishuTask && '飞书任务'].filter(Boolean).join(' · ')}</small>
              )}
              {c.agentReply && <Reply key={c.agentReply.at} c={c} rpc={rpc} run={run} outgoing={data.outgoing} />}
            </section>
          ))
        ) : (
          <small>这个对话还没有关联任务。可以让 Agent 调用 toagent_board，或在下面直接创建。</small>
        )}
        <section className="kb-pane-card">
          <div className="kb-line">
            <input
              aria-label="新任务标题"
              placeholder="为这个对话新建任务"
              maxLength={180}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <button
              disabled={!title.trim()}
              onClick={() =>
                run(async () => {
                  await rpc('linkSession', { target: { sessionId }, title });
                  setTitle('');
                })
              }
            >
              新建
            </button>
          </div>
          {data.others.length > 0 && (
            <div className="kb-line">
              <select aria-label="关联已有任务" value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">关联已有任务…</option>
                {data.others.map((c) => (
                  <option key={c.id} value={c.id}>
                    K-{c.id} · {c.title}
                  </option>
                ))}
              </select>
              <button
                disabled={!pick}
                onClick={() =>
                  run(async () => {
                    const c = data.others.find((x) => String(x.id) === pick);
                    await rpc('linkSession', { id: c.id, rev: c.rev, target: { sessionId } });
                    setPick('');
                  })
                }
              >
                关联
              </button>
            </div>
          )}
        </section>
        {error && <small role="alert">{error}</small>}
      </fieldset>
    </div>
  );
}

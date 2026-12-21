import React, { useEffect, useState } from 'react';

const stages = { review: '待验收', inbox: '收件箱', todo: '待办', active: '进行中', done: '已完成' };
const sources = { github: 'GitHub', inbox: '飞书收件箱', groups: '飞书群监控' };
const fields = { enabled: '启用', stream: '流式回复', reaction: '表情回应', groupMentions: '群里 @' };
export function RemoteBoard({ rpc, peer }) {
  const [page, show] = useState(),
    [busy, lock] = useState(true),
    [error, warn] = useState(''),
    [confirm, ask] = useState();
  const [query, setPage] = useState({ offset: 0 });
  function load(next) {
    lock(true);
    warn('');
    ask(null);
    setPage(next);
  }
  useEffect(() => {
    let active = true;
    rpc('manageAutomation', { operation: 'board.list', peer, input: query })
      .then((v) => {
        if (active) show(v);
      })
      .catch((e) => {
        if (active) warn(e.message);
      })
      .finally(() => {
        if (active) lock(false);
      });
    return () => {
      active = false;
    };
  }, [rpc, peer, query]);
  async function act(operation, input) {
    if (busy) return;
    lock(true);
    warn('');
    try {
      await rpc('manageAutomation', { operation: 'board.' + operation, peer, input });
      load({ ...query });
    } catch (e) {
      warn(e.message);
      lock(false);
    }
  }
  return (
    <details className="kb-peer">
      <summary>远程收件箱与任务 {busy ? ' · 同步中' : ''}</summary>
      {error && <p role="alert">{error}</p>}
      {page && (
        <>
          <details>
            <summary>已绑定的数据源和机器人</summary>
            <div className="kb-line">
              {page.sources.map((s) => (
                <label key={s.id}>
                  <input
                    disabled={busy}
                    type="checkbox"
                    checked={s.enabled}
                    onChange={() => act('source', { id: s.id, enabled: !s.enabled, revision: page.revision })}
                  />
                  {sources[s.id]}
                </label>
              ))}
            </div>
            {page.bots.map((b) => (
              <div key={b.id}>
                <strong>{b.name}</strong>
                <div className="kb-line">
                  {Object.entries(fields).map(([field, label]) => (
                    <label key={field}>
                      <input
                        type="checkbox"
                        disabled={busy || (!b.enabled && field !== 'enabled')}
                        checked={b[field]}
                        onChange={() =>
                          act('bot', { id: b.id, revision: b.revision, field, enabled: !b[field] })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </details>
          {!page.cards.length && <small>没有更多任务</small>}
          {page.cards.map((c) => (
            <details key={c.id}>
              <summary>
                <small>{stages[c.stage] || c.stage}</small> {c.title}
              </summary>
              <p>{c.description}</p>
              {c.result && <p>{c.result}</p>}
              {c.review && (
                <div className="kb-line">
                  {['return', 'accept'].map((decision) => (
                    <button
                      key={decision}
                      disabled={busy}
                      onClick={() => act('review', { decision, id: c.id, rev: c.rev })}
                    >
                      {decision === 'accept' ? '通过验收' : '退回待办'}
                    </button>
                  ))}
                </div>
              )}
              {c.reply &&
                (confirm === c.id ? (
                  <div className="kb-line">
                    <button onClick={() => ask(null)}>取消</button>
                    <button
                      disabled={busy}
                      onClick={() => act('reply', { id: c.id, rev: c.rev, confirm: c.id })}
                    >
                      确认回复原飞书消息
                    </button>
                  </div>
                ) : (
                  <button onClick={() => ask(c.id)}>发送完成回执</button>
                ))}
            </details>
          ))}
          {(query.offset > 0 || page.more) && (
            <div className="kb-line">
              <button disabled={busy || !query.offset} onClick={() => load({ offset: query.offset - 20 })}>
                上一页
              </button>
              <button disabled={busy || !page.more} onClick={() => load({ offset: query.offset + 20 })}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </details>
  );
}

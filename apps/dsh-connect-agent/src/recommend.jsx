import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Sparkles, FolderOpen, MessagesSquare, X, Check, ChevronDown } from 'lucide-react';
import { labels, stages } from './stages.mjs';
import { ranked, projectName } from './rank.mjs';

function Destination({ item }) {
  const Icon = item.sessionId ? MessagesSquare : FolderOpen;
  return (
    <>
      <Icon size={16} />
      <span title={item.cwd}>
        <strong>{item.title || projectName(item.cwd)}</strong>
        <small>
          {item.label} · {item.cwd}
        </small>
      </span>
    </>
  );
}
let lastModel;
export function Suggestions({ rpc, v, patch, openChat, newChat }) {
  const [items, setItems] = useState([]),
    [loading, load] = useState(true),
    [query, search] = useState(''),
    [expanded, expand] = useState(false);
  const [listError, warn] = useState('');
  useEffect(() => {
    let alive = true;
    rpc('destinations')
      .then((x) => {
        if (alive) setItems(x);
      })
      .catch(() => {
        if (alive) warn('无法加载最近对话');
      })
      .finally(() => {
        if (alive) load(false);
      });
    return () => {
      alive = false;
    };
  }, [rpc]);
  const choices = useMemo(
    () => ranked(items, { title: v.title, description: v.description }),
    [items, v.title, v.description],
  );
  const filtered = expanded
    ? choices
        .filter((x) => [x.title, x.cwd, x.label].join(' ').toLowerCase().includes(query.toLowerCase()))
        .slice(0, 40)
    : [choices.find((x) => x.sessionId), choices.find((x) => !x.sessionId)].filter(Boolean);
  const choose = (x) => {
    const { cwd, sessionId, workspaceId, deviceId, label, title, watchOnly } = x;
    patch({ target: { cwd, sessionId, workspaceId, deviceId, label, title, ...(watchOnly && { watchOnly }) } });
    expand(false);
    search('');
  };
  return (
    <section className="kb-suggest">
      <div className="kb-line">
        <b>
          {v.target
            ? '已关联'
            : loading
              ? '读取工作区…'
              : filtered.some((x) => x.score)
                ? '推荐关联'
                : '最近使用'}
        </b>
        <button onClick={() => expand(!expanded)} aria-expanded={expanded}>
          {expanded ? '收起' : v.target ? '更换' : '全部'}
          <ChevronDown size={13} />
        </button>
      </div>
      {v.target && (
        <div className="kb-picked">
          <Destination item={v.target} />
          {v.target.sessionId && <button onClick={() => openChat(v.target.sessionId)}>打开</button>}
          {v.target.sessionId && <em>{v.target.watchOnly ? '仅跟踪' : '跟踪'}</em>}
          <button aria-label="取消关联" onClick={() => patch({ target: null })}>
            <X size={14} />
          </button>
        </div>
      )}
      {expanded && (
        <input
          aria-label="搜索对话和工作区"
          placeholder="搜索对话、工作区或设备"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {(!v.target || expanded) && (
        <div className="kb-choices">
          {filtered.map((x) => (
            <div className="kb-choice" key={x.sessionId || JSON.stringify([x.deviceId, x.workspaceId, x.cwd])}>
              <button onClick={() => choose(x)}>
                <Destination item={x} />
                <em>{x.watchOnly ? '仅跟踪' : x.sessionId ? '接续对话' : '使用工作区'}</em>
              </button>
              {!x.sessionId && newChat && (
                <button className="kb-new-chat" title="在此工作区新建对话并关联" onClick={() => newChat(x)}>
                  新对话
                </button>
              )}
            </div>
          ))}
          {!loading && !filtered.length && <small>{listError || '暂无可关联的对话或工作区'}</small>}
        </div>
      )}
    </section>
  );
}
export function Analysis({ rpc, v, patch, openFlow, children, disabled }) {
  const [models, setModels] = useState([]),
    [index, pick] = useState(0),
    [state, setState] = useState({});
  const key = JSON.stringify([v.title, v.description, v.rev, index]);
  const { pending, result, error } = state.key === key ? state : {};
  const ticket = useRef(0);
  useEffect(() => {
    let alive = true;
    rpc('catalog')
      .then(({ models }) => {
        if (alive) {
          setModels(models);
          pick(
            Math.max(
              0,
              models.findIndex((m) => m.id === lastModel?.id && m.provider === lastModel?.provider),
            ),
          );
        }
      })
      .catch(() => {
        if (alive) setModels([]);
      });
    return () => {
      alive = false;
    };
  }, [rpc]);
  const model = models[index];
  async function analyze() {
    const token = ++ticket.current;
    setState({ key, pending: true });
    try {
      const answer = await rpc('analyze', {
        id: v.id,
        rev: v.rev,
        title: v.title,
        description: v.description,
        provider: model.provider,
        model: model.id,
      });
      if (token === ticket.current) setState({ key, result: answer });
    } catch (e) {
      if (token === ticket.current) setState({ key, error: e.message });
    }
  }
  const link =
    (result?.link && Number(v.link) !== result.link) || (result?.link && v.linkStage !== result.linkStage);

  return (
    <>
      <div className="kb-task-head">
        {children}
        {!disabled && (
          <div className="kb-tools">
            <button
              disabled={!v.title.trim() || pending || !model}
              onClick={analyze}
              title={
                model
                  ? '向所选模型提供任务内容、候选标题、目录名和时间，推荐关联与完成后联动'
                  : '请先配置 DSH 模型'
              }
            >
              <Sparkles size={15} />
              {pending ? '分析中…' : 'Agent 分析'}
            </button>
            {model ? (
              <select
                value={index}
                aria-label="分析模型"
                onChange={(e) => {
                  const i = Number(e.target.value);
                  pick(i);
                  lastModel = models[i];
                }}
              >
                {models.map((m, i) => (
                  <option key={i} value={i}>
                    {m.provider} · {m.name || m.id}
                  </option>
                ))}
              </select>
            ) : (
              <small>未配置模型</small>
            )}
          </div>
        )}
      </div>
      {!disabled && (error || result) && (
        <div className="kb-analysis">
          <small role="status">
            {error ||
              result?.reason ||
              (result
                ? '分析完成，建议可单独采纳。'
                : '仅在点击分析时向所选模型提供任务内容、候选标题、目录名和时间。')}
          </small>
          {result?.target && (
            <button className="kb-match" onClick={() => patch({ target: result.target })}>
              <Destination item={result.target} />
              <em>采用</em>
            </button>
          )}
          {result?.follow && (
            <button
              className="kb-rule"
              disabled={v.follow === result.follow}
              onClick={() => {
                patch({ follow: result.follow });
                openFlow();
              }}
            >
              <span>完成后新建 · {result.follow}</span>
              {v.follow === result.follow ? <Check size={15} /> : <em>{v.follow ? '替换' : '采用'}</em>}
            </button>
          )}
          {result?.link && (
            <button
              className="kb-rule"
              disabled={!link}
              onClick={() => {
                patch({ link: result.link, linkStage: result.linkStage });
                openFlow();
              }}
            >
              <span>
                K-{result.link} · {result.linkTitle} → {labels[stages.indexOf(result.linkStage)]}
              </span>
              {!link ? <Check size={15} /> : <em>{v.link ? '替换' : '采用'}</em>}
            </button>
          )}
        </div>
      )}
    </>
  );
}
export function Continue({ item, send, other, handoff }) {
  return (
    <>
      <h2>
        <MessagesSquare size={19} />
        接续已有对话
      </h2>
      <div className="kb-picked">
        <Destination item={item} />
      </div>
      {handoff}
      <footer>
        <button onClick={other}>改为新建对话</button>
        <button className="kb-major" onClick={send}>
          发送到此对话
        </button>
      </footer>
    </>
  );
}

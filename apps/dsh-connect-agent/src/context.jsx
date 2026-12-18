import React from 'react';
import { RefreshCw, CalendarClock, MessagesSquare, FileText, ArrowUpRight } from 'lucide-react';
import { timeLabel, taskFacts, assignmentText } from './task-context.mjs';
import { linkedTask } from './links.mjs';

export function ContextBadge({ card, now }) {
  const t = linkedTask(card);
  if (!t) return null;
  const due = timeLabel(t.due);
  const late = card.stage !== 'done' && Number(t.due?.timestamp) + (t.due?.is_all_day ? 86400000 : 0) < now;
  return (
    <span className="kb-context-badge">
      {due && (
        <span className={late ? 'late' : ''}>
          <CalendarClock size={13} />
          {late ? '已逾期 · ' : ''}
          {due} 截止
        </span>
      )}
      {!!t.comments?.length && (
        <span>
          <MessagesSquare size={13} />
          {t.comments.length}
          {t.older ? '+' : ''}
        </span>
      )}
    </span>
  );
}
export function SourceContext({ task, description, readComments, enable, refresh }) {
  const facts = taskFacts(task),
    comments = task.comments;
  const original = task.description && task.description !== description;
  const names = new Map(comments?.map((x) => [x.id, x.author]));
  return (
    <section className="kb-context">
      <div className="kb-line">
        <FileText size={16} />
        <b>飞书任务</b>
        {refresh && (
          <button title="刷新飞书任务和评论" aria-label="刷新飞书任务和评论" onClick={refresh}>
            <RefreshCw size={14} />
          </button>
        )}
        <a
          href={'https://applink.feishu.cn/client/todo/detail?guid=' + encodeURIComponent(task.guid)}
          target="_blank"
          rel="noreferrer"
        >
          查看原任务 <ArrowUpRight size={14} />
        </a>
      </div>
      {!!facts.length && (
        <dl>
          {facts.map(([key, v]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {original && (
        <details>
          <summary>飞书原始描述</summary>
          <p>{task.description}</p>
        </details>
      )}
      {!readComments && <button onClick={enable}>授权同步任务评论</button>}
      {comments?.length ? (
        <details open>
          <summary>
            讨论 · {comments.length}
            {task.older ? '+' : ''}
            {!readComments ? ' · 本地缓存' : ''}
          </summary>
          <div className="kb-discussion">
            {[...comments].reverse().map((x) => (
              <div key={x.id}>
                <b>{x.author}</b> {x.parent && <small>回复 {names.get(x.parent) || '#' + x.parent}</small>}{' '}
                <time>{timeLabel(x.at)}</time>
                <p>{x.content}</p>
              </div>
            ))}
          </div>
        </details>
      ) : (
        readComments && <small>{comments ? '还没有评论' : '等待同步评论'}</small>
      )}
    </section>
  );
}

export function Handoff({ c, options, change, Toggle }) {
  const t = linkedTask(c);
  return (
    <div className="kb-handoff">
      <label className="kb-prompt">
        <span>
          补充执行要求<small>仅发送给本次 Agent</small>
        </span>
        <textarea
          rows={3}
          maxLength={6000}
          value={options.supplement}
          placeholder="补充背景、限制、期望交付物或验收标准…"
          onChange={(e) => change({ ...options, supplement: e.target.value })}
        />
      </label>
      {!!t?.comments?.length && (
        <Toggle
          label="附带飞书评论"
          hint="优先附带最近讨论，最多 1 万字。"
          value={options.includeComments}
          onChange={(includeComments) => change({ ...options, includeComments })}
        />
      )}
      <details>
        <summary>预览发送内容</summary>
        <p>{assignmentText(c, options)}</p>
      </details>
    </div>
  );
}

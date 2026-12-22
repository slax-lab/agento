import { taskChats } from './visibility.mjs';
import { ContextBadge } from './context.jsx';
import React, { useState, useRef, useEffect } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  closestCenter,
  pointerWithin,
} from '@dnd-kit/core';
import {
  Inbox,
  GitPullRequest,
  CircleDashed,
  CircleDot,
  Eye,
  CircleCheck,
  Flag,
  Plus,
  ChevronDown,
  ChevronRight,
  MessagesSquare,
  ListChecks,
  NotebookText,
  Workflow,
  Bot,
  Undo2,
  Check,
  Send,
  GripVertical,
} from 'lucide-react';
import { labels, stages } from './stages.mjs';

const marks = [Inbox, CircleDashed, CircleDot, Eye, CircleCheck];
const colors = ['#728199', '#5384dc', '#ce8722', '#9361dc', '#229773'];
const when = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
export function Origin({ card }) {
  const s = card.source;
  const Glyph =
    s?.kind === 'github'
      ? s.pr
        ? GitPullRequest
        : CircleDot
      : s?.kind === 'task'
        ? ListChecks
        : s?.dm
          ? Send
          : s
            ? MessagesSquare
            : NotebookText;
  return (
    <span className={'kb-origin ' + (s?.kind || 'local')} title={s?.name || '本地任务'}>
      <Glyph size={14} />
      <span>{s?.name || '本地'}</span>
    </span>
  );
}
function Face({ c, now }) {
  const description = c.description.startsWith(c.title + '\n')
    ? c.description.slice(c.title.length)
    : c.description;
  return (
    <>
      <div className="kb-meta">
        <span>K-{c.id}</span>
        {c.priority && <Flag aria-label="优先" size={13} fill="currentColor" className="kb-flag" />}
        {!!(c.link || c.follow || c.parent) && <Workflow size={14} aria-label="联动" />}
        <time title={new Date(c.created).toLocaleString()}>{when.format(c.created)}</time>
      </div>
      <div className="kb-copy">
        <strong>{c.title}</strong>
        {description && description !== c.title && <p>{description}</p>}
      </div>
      <ContextBadge card={c} now={now} />
      <div className="kb-foot">
        <Origin card={c} />
        {c.feishuTask && <span className="kb-linked"><ListChecks size={13} />飞书任务</span>}
        {!c.run && !c.assignment && c.target && (
          <span className="kb-agent" title={c.target.label + ' · ' + c.target.cwd}>
            <Bot size={14} />
            {c.target.title || c.target.cwd.split('/').at(-1)}
          </span>
        )}
        {!c.run && c.assignment && (
          <span className="kb-agent" title={c.assignment}>
            <Bot size={14} />
            {c.assignment.split(' · ').at(-1)}
          </span>
        )}
        {c.run && (
          <span
            className="kb-agent"
            title={[c.run.label, c.run.model, c.run.cwd].filter(Boolean).join(' · ')}
          >
            <Bot size={14} />
            {c.run.label.split(' · ')[0]}
          </span>
        )}
      </div>
      {c.checks?.length > 0 && (
        <div className="kb-state">
          <ListChecks size={14} />
          {c.checks.filter((x) => x.done).length} / {c.checks.length} 项
        </div>
      )}
      {c.automation?.pending || c.automation?.error ? (
        <div className={'kb-state ' + (c.automation.error ? 'issue' : 'live')}>
          <i />
          {c.automation.error ? '自动处理暂停' : '等待自动处理'} · {c.automation.label}
        </div>
      ) : (
        c.run && (
          <div
            className={
              'kb-state ' + (c.run.live ? 'live' : /失败|中断|核实/.test(c.run.status) ? 'issue' : '')
            }
          >
            <i />
            {c.run.status}
          </div>
        )
      )}
    </>
  );
}
export function ChatLinks({ c, openChat, busy }) {
  const chats = taskChats(c);
  if (!chats.length && !c?.run?.live) return null;
  return <div className="kb-chat-links">
    {chats.map(({ id, label }) => (
      <button key={id} disabled={busy} onClick={() => openChat(c, id)}>
        <MessagesSquare size={14} />{label}
      </button>
    ))}
    {c.run?.live && !c.run.sessionId && <small>正在创建执行对话…</small>}
  </div>;
}
function Card({ c, open, move, busy, now, openChat }) {
  const locked = busy || !!c.run?.live;
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: c.id,
    data: { card: c },
    disabled: locked,
  });
  const done = c.stage === 'done';
  return (
    <article data-card-id={c.id} ref={setNodeRef} className={isDragging ? 'dragging' : ''}>
      <button
        className="kb-face"
        onClick={() => open(c)}
        {...(!locked ? { onPointerDown: listeners?.onPointerDown } : {})}
      >
        <Face now={now} c={c} />
      </button>
      <ChatLinks {...{ c, openChat, busy }} />
      {!locked && (
        <div className="kb-actions">
          <button
            className="kb-grip"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={'移动 K-' + c.id}
          >
            <GripVertical size={16} />
          </button>
          <button
            className="kb-complete"
            title={done ? '重开任务' : '完成任务'}
            aria-label={done ? '重开任务' : '完成任务'}
            onClick={() => move(c, done ? 'todo' : 'done')}
          >
            {done ? <Undo2 size={15} /> : <Check size={15} />}
          </button>
        </div>
      )}
    </article>
  );
}
function Column({ stage, index, cards, collapsed, fold, open, add, connected, ...rest }) {
  const mini = collapsed.includes(stage);
  const { setNodeRef, isOver } = useDroppable({ id: stage, disabled: mini });
  const Mark = marks[index];
  const connect = stage === 'inbox' && !connected;
  return (
    <section
      ref={setNodeRef}
      style={{ '--tone': colors[index] }}
      className={'kb-col ' + stage + (mini ? ' mini' : '') + (isOver ? ' over' : '')}
    >
      <div className="kb-line">
        <button
          className="kb-stage"
          aria-expanded={!mini}
          title={mini ? '展开' : '折叠'}
          onClick={() => fold(mini ? collapsed.filter((x) => x !== stage) : [...collapsed, stage])}
        >
          <Mark size={17} strokeWidth={2.2} />
          {labels[index]}
          <em>{cards.length}</em>
          {mini ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </button>
        {!mini && (
          <button aria-label={'添加到' + labels[index]} onClick={() => add(stage)}>
            <Plus size={17} />
          </button>
        )}
      </div>
      {!mini && (
        <div className="kb-stack">
          {cards.map((c) => (
            <Card key={c.id} c={c} open={open} {...rest} />
          ))}
          {!cards.length && (
            <button className="kb-empty" onClick={() => (connect ? open('settings') : add(stage))}>
              {connect ? <Send size={15} /> : <Plus size={15} />}
              {connect ? '添加数据源' : '添加任务'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
const locate = (args) => (args.pointerCoordinates ? pointerWithin(args) : closestCenter(args));
export function BoardView({ shown, view, move, grid, searching, ...rest }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const pan = useRef();
  const [drag, setDrag] = useState(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={locate}
      onDragStart={(e) => setDrag(e.active.data.current.card)}
      onDragCancel={() => setDrag(null)}
      onDragEnd={({ active, over }) => {
        setDrag(null);
        const c = active.data.current?.card;
        if (c && over && over.id !== c.stage) move(c, over.id);
      }}
    >
      <div
        ref={grid}
        className={'kb-grid ' + view}
        onPointerDown={(e) => {
          const el = e.currentTarget;
          if (
            view !== 'board' ||
            e.button !== 0 ||
            e.pointerType === 'touch' ||
            e.target.closest('article,button,a,input') ||
            el.scrollWidth <= el.clientWidth
          )
            return;
          pan.current = { x: e.clientX, left: el.scrollLeft };
          el.setPointerCapture(e.pointerId);
          el.dataset.panning = 'true';
        }}
        onPointerMove={(e) => {
          if (pan.current && e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.scrollLeft = pan.current.left + pan.current.x - e.clientX;
        }}
        onLostPointerCapture={(e) => {
          pan.current = null;
          delete e.currentTarget.dataset.panning;
        }}
      >
        {stages.map((stage, index) => {
          const cards = shown.filter(c => c.stage === stage);
          if (searching && !drag && !cards.length) return null;
          return (
            <Column
              now={now}
              key={stage}
              stage={stage}
              index={index}
              cards={cards}
              move={move}
              {...rest}
            />
          );
        })}
      </div>
      <DragOverlay dropAnimation={null}>
        {drag && (
          <article className="kb-floating">
            <div className="kb-face">
              <Face now={now} c={drag} />
            </div>
          </article>
        )}
      </DragOverlay>
    </DndContext>
  );
}

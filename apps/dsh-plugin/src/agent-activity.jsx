import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  IconAgentsOutlineRegular,
  IconChevronUpOutlineRegular,
  IconListPenOutlineRegular,
  IconRightUpOutlineRegular,
  IconTerminalOutlineRegular,
  IconCheckCircleFillRegular,
  Menu,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { activityOf, attentionOf, currentActivity, phaseLabels, previewRows } from './agent-activity.mjs';

export const pendingLabel = (kind) => ({ question: '待回答', approval: '待审批', pending: '待处理' })[kind];
const groups = {
  plan: { title: '执行进度', Icon: IconListPenOutlineRegular, order: 180 },
  agent: { title: '后台 Agent', Icon: IconAgentsOutlineRegular, order: 205 },
  job: { title: '后台任务', Icon: IconTerminalOutlineRegular, order: 210 },
};

export function StepMark({ status }) {
  return (
    <span role="img" aria-label={phaseLabels[status]} title={phaseLabels[status]}>
      {status === 'done' ? (
        <IconCheckCircleFillRegular size={15} />
      ) : status === 'running' ? (
        <StateDot state="ongoing" size={15} />
      ) : (
        <span className="ac-step-mark">
          {['attention', 'failed'].includes(status) ? '!' : status === 'canceled' ? '×' : ''}
        </span>
      )}
    </span>
  );
}

function Preview({ field, value, showDetails, close }) {
  const rows = field === 'plan' && !value.plan.length ? (value.recent ?? []) : previewRows(value, field);
  const plan = field === 'plan';
  const list = useRef(null);
  const current = plan ? currentActivity(value).current?.id : undefined;
  useLayoutEffect(() => {
    // Scroll only the menu, and only on a step change. Never move the chat.
    const box = list.current;
    const step = box?.querySelector('[aria-current="step"]');
    if (!step || box.scrollHeight <= box.clientHeight) return;
    const top = step.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (top < 0 || top + step.offsetHeight > box.clientHeight) {
      box.scrollTop += top - Math.max(0, (box.clientHeight - step.offsetHeight) / 2);
    }
  }, [current]);
  function details(row) {
    close();
    showDetails(field, row?.id);
  }
  return (
    <div className="ac-work ac-preview">
      <div className="ac-preview-head">
        <strong>{groups[field].title}</strong>
        {plan && (
          <button role="menuitem" type="button" onClick={() => details()}>
            详情 <IconRightUpOutlineRegular size={13} />
          </button>
        )}
      </div>
      <ul ref={list} className="ac-work-steps">
        {rows.map((row) => (
          <li key={row.id} data-phase={row.status} aria-current={row.id === current ? 'step' : undefined}>
            <StepMark status={row.status} />
            <span className="ac-preview-text">
              {row.text}
              {!plan && <small>{phaseLabels[row.status]}</small>}
            </span>
            {!plan && (
              <button
                role="menuitem"
                type="button"
                aria-label={row.text + ' 详情'}
                onClick={() => details(row)}
              >
                详情 <IconRightUpOutlineRegular size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ActivityEntry({ field, value, menu, setMenu, open, label, children }) {
  const timer = useRef();
  const shown = menu?.field === field;
  const pinned = shown && menu.pinned;
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const close = () => {
    cancel();
    setMenu((current) => (current?.field === field ? null : current));
  };
  const hover = (e) => {
    // A layout change can move a new trigger under a stationary cursor.
    // Only real pointer movement should start a hover preview.
    if (e.pointerType !== 'mouse' || shown || menu?.pinned || timer.current != null) return;
    timer.current = setTimeout(() => setMenu((current) => (current?.pinned ? current : { field })), 220);
  };
  return (
    <Menu
      dense
      portal
      side="top"
      align="start"
      open={shown}
      onClose={close}
      closeOnPointerLeave={!pinned}
      className={'ac-dock-' + field}
      listClassName="ac-preview-menu"
      anchor={
        <button
          className={'ac-active-' + field}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={shown}
          onPointerMove={hover}
          onPointerLeave={() => {
            cancel();
            timer.current = undefined;
          }}
          onClick={() => {
            cancel();
            setMenu(pinned ? null : { field, pinned: true });
          }}
        >
          {children}
          <IconChevronUpOutlineRegular size={12} />
        </button>
      }
    >
      {shown && <Preview field={field} value={value} showDetails={open} close={close} />}
    </Menu>
  );
}

function ActivityDock({ value, open }) {
  const [menu, setMenu] = useState(null);
  const { current, done, total, agents, jobs } = currentActivity(value);
  const shared = { value, open, menu, setMenu };
  const running = !!value?.running && !current;
  const fields = { plan: !!current || running, agent: agents > 0, job: jobs > 0 };
  // A completed group must not reopen a previously pinned preview next turn.
  if (menu && !fields[menu.field]) setMenu(null);
  if (!fields.plan && !agents && !jobs) return null;
  return (
    <div className="ac-activity-line">
      {running && <ActivityEntry {...shared} field="plan" label="任务进行中，查看执行详情">
        <StateDot state="ongoing" size={15} />
        <span className="ac-step-title">进行中{value.recent?.length ? ' · ' + value.recent.at(-1).text : ''}</span>
      </ActivityEntry>}
      {current && (
        <ActivityEntry
          {...shared}
          field="plan"
          label={'执行进度，已完成 ' + done + '/' + total + '，' + current.text}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="currentColor" opacity=".2" />
            <circle
              cx="8"
              cy="8"
              r="6"
              stroke="var(--ac-accent)"
              pathLength="1"
              transform="rotate(-90 8 8)"
              strokeDasharray={done / total + ' 1'}
            />
          </svg>
          <span className="ac-step-title">{current.text}</span>
          <span className="ac-step-count">
            {done}/{total}
          </span>
        </ActivityEntry>
      )}
      {['agent', 'job'].map((field) => {
        if (!fields[field]) return null;
        const count = field === 'agent' ? agents : jobs;
        const { title, Icon } = groups[field];
        return (
          <ActivityEntry key={field} {...shared} field={field} label={title + ' ' + count}>
            <Icon size={16} />
            <span>{field === 'agent' ? 'Agent' : '任务'}</span>
            {count}
          </ActivityEntry>
        );
      })}
    </div>
  );
}

function ActivityLine({ sid, useSessions, useSessionStatus, open }) {
  const value = useSessions((list) => activityOf(list, sid));
  const attention = useSessions((list) => attentionOf(list, sid));
  const answering = useSessionStatus((status) => !!status.get(sid)?.pendingInteraction);
  if (answering || value?.pending) return null;
  if (attention)
    return (
      <div className="ac-activity-line">
        <span className="ac-pending" role="status">
          {pendingLabel(attention)}
        </span>
      </div>
    );
  return <ActivityDock key={sid} value={value} open={open} />;
}

// Every step points to the same plan. Offer its detail action only once.
function PanelDetail({ field, open, sid, itemId, dismissOverlay, useSessions }) {
  const show = useSessions((list) => {
    if (field !== 'plan') return true;
    const value = activityOf(list, sid);
    return (currentActivity(value).current || value?.plan?.[0])?.id === itemId;
  });
  if (!show) return null;
  return (
    <button
      className="ac-panel-detail"
      type="button"
      onClick={() => {
        dismissOverlay();
        open(sid, field, itemId);
      }}
    >
      详情
    </button>
  );
}
const empty = [];
export function registerActivity(ctx, open) {
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'agent-connect-activity',
        order: 10,
        inject: (sid) => ({ sid, open: (field, item) => open(sid, field, item) }),
      },
      (props) => (props.sid?.startsWith('agent-connect-') ? <ActivityLine {...props} /> : null),
    ),
  );
  ctx.inject(['sessionPanelActivities'], (scope) => {
    const list = scope.sessions.list;
    for (const [field, { title, Icon, order }] of Object.entries(groups)) {
      const id = 'agent-connect-' + field;
      const slot = 'conversation.session.panel.activity.icon';
      if (Icon)
        scope.slots.inject(slot, () =>
          scope.slots.register({ name: slot, key: id }, () => <Icon size={16} />),
        );
      const actions = 'conversation.session.panel.activity.item.actions';
      scope.slots.inject(actions, () =>
        scope.slots.register({ name: actions, key: id, inject: (sid) => ({ sid }) }, (props) => (
          <PanelDetail {...props} field={field} open={open} />
        )),
      );
      scope.effect(() =>
        scope.sessionPanelActivities.register({
          id,
          order,
          title: () => title,
          observe(sid) {
            if (!sid.startsWith('agent-connect-'))
              return { getSnapshot: () => empty, subscribe: () => () => {} };
            let last,
              snapshot = empty;
            return {
              getSnapshot() {
                const value = activityOf(list.getSnapshot(), sid);
                const rows = field === 'plan' ? value?.plan : value?.rows;
                if (rows !== last) {
                  last = rows;
                  snapshot = previewRows(value, field).map((row) => ({ ...row, time: null }));
                }
                return snapshot;
              },
              subscribe: (listener) => list.subscribe(listener),
            };
          },
        }),
      );
    }
  });
}

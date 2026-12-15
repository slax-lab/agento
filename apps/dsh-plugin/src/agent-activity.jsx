import React from 'react';
import {
  IconAgentsOutlineRegular,
  IconChevronRightOutlineRegular,
  IconListPenOutlineRegular,
  IconTerminalOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { activityOf, attentionOf, currentActivity } from './agent-activity.mjs';

export const pendingLabel = (kind) => ({ question: '待回答', approval: '待审批', pending: '待处理' })[kind];

function ActivityLine({ sid, useSessions, useSessionStatus, open }) {
  const value = useSessions((list) => activityOf(list, sid));
  const attention = useSessions((list) => attentionOf(list, sid));
  const answering = useSessionStatus((status) => !!status.get(sid)?.pendingInteraction);
  // Keep the panel entries available, but give a question or approval the entire dock.
  if (answering || value?.pending) return null;
  if (attention)
    return (
      <div className="ac-activity-line">
        <span className="ac-pending" role="status">
          {pendingLabel(attention)}
        </span>
      </div>
    );
  const { current, done, total, agents, jobs } = currentActivity(value);
  if (!current && !agents && !jobs) return null;
  const summary = [
    current && current.text,
    current && '已完成 ' + done + '/' + total,
    agents > 0 && agents + ' 个后台 Agent',
    jobs > 0 && jobs + ' 个后台任务',
  ]
    .filter(Boolean)
    .join('，');
  return (
    <div className="ac-activity-line">
      <button
        type="button"
        className="ac-active-step"
        onClick={open}
        title={summary}
        aria-label={summary + '，查看详情'}
      >
        {current && (
          <>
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
          </>
        )}
        {agents > 0 && (
          <span className="ac-running-count">
            <IconAgentsOutlineRegular size={16} />
            {!current && '后台 Agent '}
            {agents}
          </span>
        )}
        {jobs > 0 && (
          <span className="ac-running-count">
            <IconTerminalOutlineRegular size={16} />
            {!current && '后台任务 '}
            {jobs}
          </span>
        )}
        <IconChevronRightOutlineRegular size={14} />
      </button>
    </div>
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
        inject: (sid) => ({ sid, open: () => open(sid) }),
      },
      (props) => (props.sid?.startsWith('agent-connect-') ? <ActivityLine {...props} /> : null),
    ),
  );

  // DSH's panel consumes observable lists. All views share the Session's
  // existing projection stream. No per-row watch or background resume.
  ctx.inject(['sessionPanelActivities'], (scope) => {
    const list = scope.sessions.list;
    for (const [field, title] of [
      ['plan', '当前进度'],
      ['rows', '后台 Agent 与任务'],
    ]) {
      const id = 'agent-connect-' + field;
      const Icon = field === 'plan' ? IconListPenOutlineRegular : IconAgentsOutlineRegular;
      const slot = 'conversation.session.panel.activity.icon';
      if (Icon)
        scope.slots.inject(slot, () =>
          scope.slots.register({ name: slot, key: id }, () => <Icon size={16} />),
        );
      scope.effect(() =>
        scope.sessionPanelActivities.register({
          id,
          order: field === 'plan' ? 180 : 205,
          title: () => title,
          observe(sid) {
            if (!sid.startsWith('agent-connect-'))
              return { getSnapshot: () => empty, subscribe: () => () => {} };
            let last,
              snapshot = empty;
            const action = { kind: 'goto', onClick: () => open(sid) };
            return {
              getSnapshot() {
                const rows = activityOf(list.getSnapshot(), sid)?.[field];
                if (rows !== last) {
                  last = rows;
                  snapshot = rows?.map((row) => ({ ...row, action, time: null })) || empty;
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

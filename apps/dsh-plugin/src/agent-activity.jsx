import React from 'react';
import { IconAgentsOutlineRegular, IconListPenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { activityOf, attentionOf, currentActivity } from './agent-activity.mjs';

export const pendingLabel = kind => ({ question: '待回答', approval: '待审批', pending: '待处理' })[kind];

function ActivityLine({ sid, useSessions, open }) {
  const value = useSessions(list => activityOf(list, sid));
  const attention = useSessions(list => attentionOf(list, sid));
  const pending = value?.pending ? undefined : attention;
  const { current, done, total, agents, jobs } = currentActivity(value);
  if (!current && !agents && !jobs && !pending) return null;
  return <div className="ac-activity-line">
    {pending && <span role="status">{pendingLabel(pending)}</span>}
    {current && <button type="button" onClick={open} title={current.text} className="ac-active-step">
      <span>进度 {done}/{total}</span><span>{current.text}</span>
    </button>}
    {(agents > 0 || jobs > 0) && <button type="button" onClick={open}>
      {[agents > 0 && '后台 Agent ' + agents, jobs > 0 && '后台任务 ' + jobs].filter(Boolean).join(' · ')}
    </button>}
  </div>;
}

const empty = [];
export function registerActivity(ctx, open) {
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'agent-connect-activity', order: 10,
    inject: sid => ({ sid, open: () => open(sid) }),
  }, props => props.sid?.startsWith('agent-connect-') ? <ActivityLine {...props} /> : null));

  // DSH's panel consumes observable lists. All views share the Session's
  // existing projection stream. No per-row watch or background resume.
  ctx.inject(['sessionPanelActivities'], scope => {
    const list = scope.sessions.list;
    for (const [field, title] of [['plan', '当前进度'], ['rows', '后台 Agent 与任务']]) {
      const id = 'agent-connect-' + field;
      const Icon = field === 'plan' ? IconListPenOutlineRegular : IconAgentsOutlineRegular;
      const slot = 'conversation.session.panel.activity.icon';
      if (Icon) scope.slots.inject(slot, () => scope.slots.register({ name: slot, key: id }, () => <Icon size={16} />));
      scope.effect(() => scope.sessionPanelActivities.register({
        id, order: field === 'plan' ? 180 : 205, title: () => title,
        observe(sid) {
          if (!sid.startsWith('agent-connect-')) return { getSnapshot: () => empty, subscribe: () => () => {} };
          let last, snapshot = empty;
          const action = { kind: 'goto', onClick: () => open(sid) };
          return {
            getSnapshot() {
              const rows = activityOf(list.getSnapshot(), sid)?.[field];
              if (rows !== last) {
                last = rows;
                snapshot = rows?.map(row => ({ ...row, action, time: null })) || empty;
              }
              return snapshot;
            },
            subscribe: listener => list.subscribe(listener),
          };
        },
      }));
    }
  });
}

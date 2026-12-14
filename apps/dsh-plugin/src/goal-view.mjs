import { sessionId } from './history.mjs';
export function goalView(id, value, previous) {
  if (!value?.objective) return null;
  const phase = ['active', 'paused', 'blocked', 'complete'].includes(value.status) ? value.status : 'blocked';
  const key = sessionId(JSON.stringify([id, value.createdAt || value.objective]));
  const now = Date.now();
  const prev = previous?.goal.id === key ? previous : undefined;
  const time = (t) => (!t ? undefined : t < 1e12 ? t * 1000 : t);
  const changed = !prev || prev.goal.phase !== phase || prev.goal.objective !== value.objective;
  // DSH requires a positive integer. Neither provider uses DSH round budgets.
  return {
    goal: {
      id: key,
      revision: (prev?.goal.revision || 0) + (changed ? 1 : 0),
      objective: value.objective,
      phase,
      maxGoalRounds: Number.MAX_SAFE_INTEGER,
      ...(phase === 'blocked' && {
        blockedReason: {
          code: String(value.status || 'blocked'),
          message:
            value.completion_criterion ||
            (value.status === 'usageLimited'
              ? '额度已用完'
              : value.status === 'budgetLimited'
                ? '目标预算已用完'
                : '远端目标受阻'),
        },
      }),
    },
    roundsStarted: value.turns_used || 0,
    createdAt: time(value.createdAt) || prev?.createdAt || now,
    updatedAt: time(value.updatedAt) || (changed ? now : prev.updatedAt),
  };
}

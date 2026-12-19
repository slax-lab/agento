export const sources = {
  local: '本地任务',
  task: '飞书任务',
  dm: '飞书私聊',
  mention: '群里 @ 我',
  group: '飞书群监控',
  issue: 'GitHub Issue',
  pr: 'GitHub PR',
};
export const eligible = (c) => !c.source?.shared && !c.run?.live && ['inbox', 'todo'].includes(c.stage);
export function sourceOf(s) {
  if (!s) return 'local';
  if (s.shared) return;
  if (s.kind === 'github') return s.pr ? 'pr' : 'issue';
  if (s.kind === 'personal') return s.dm ? 'dm' : 'mention';
  if (s.kind === 'message' && !s.dm && !s.shareId) return 'group';
  if (s.kind === 'task') return 'task';
}

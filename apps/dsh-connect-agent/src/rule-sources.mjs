// The settings UI and the rule engine consume the same definitions. New
// source kinds must declare both their matcher and their authorization check.
export function sourceRegistry(definitions) {
  const entries = new Map();
  for (const def of definitions) {
    if (
      !def.id ||
      entries.has(def.id) ||
      !def.label ||
      typeof def.match !== 'function' ||
      typeof def.binding !== 'function'
    )
      throw Error('数据源定义无效或重复');
    entries.set(def.id, Object.freeze({ ...def }));
  }
  return {
    sources: Object.freeze(Object.fromEntries([...entries].map(([id, d]) => [id, d.label]))),
    sourceOf(s) {
      if (s?.shared) return;
      const matches = [...entries.values()].filter((d) => d.match(s));
      if (matches.length === 1) return matches[0].id;
    },
    binding: (b, id, s) => entries.get(id)?.binding(b, s),
  };
}

function feishu(id, label, setting, flag, match) {
  return {
    id,
    label,
    match,
    binding(b, s) {
      const cfg = b.setting(setting);
      if (!cfg.enabled || !cfg.account || (s && (s.account !== cfg.account || s.profile !== cfg.profile)))
        return;
      if (
        flag
          ? !cfg[flag]
          : cfg.groupEnabled === false ||
            !cfg.groups?.length ||
            (s && !cfg.groups.some((g) => g.id === s.chat))
      )
        return;
      return JSON.stringify([cfg.account, cfg.profile]);
    },
  };
}
function github(id, label, flag, isPR) {
  return {
    id,
    label,
    match: (s) => s?.kind === 'github' && !!s.pr === isPR,
    binding(b, s) {
      const cfg = b.setting('github');
      if (
        !cfg.enabled ||
        !cfg.id ||
        !cfg[flag] ||
        (s && (s.account !== cfg.id || !cfg.repos?.split(', ').includes(s.repo)))
      )
        return;
      return JSON.stringify([cfg.id, cfg.profile]);
    },
  };
}
export const { sources, sourceOf, binding } = sourceRegistry([
  { id: 'local', label: '本地任务', match: (s) => !s, binding: () => 'local' },
  feishu('task', '飞书任务', 'inbox', 'tasks', (s) => s?.kind === 'task'),
  feishu('dm', '飞书私聊', 'inbox', 'privateChats', (s) => s?.kind === 'personal' && s.dm),
  feishu('mention', '群里 @ 我', 'inbox', 'mentions', (s) => s?.kind === 'personal' && !s.dm),
  feishu('group', '飞书群监控', 'feishu', null, (s) => s?.kind === 'message' && !s.dm && !s.shareId),
  github('issue', 'GitHub Issue', 'issues', false),
  github('pr', 'GitHub PR', 'reviews', true),
]);
export const eligible = (c) => !c.source?.shared && !c.run?.live && ['inbox', 'todo'].includes(c.stage);

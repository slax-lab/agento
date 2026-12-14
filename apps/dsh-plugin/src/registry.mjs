// The native gateway starts before the controllers. Its schema view must only
// depend on the native registry, so desktop startup never waits for a session.
// Only rewrite these namespace/lookup pairs. Other Agent and Session consumers
// must continue resolving through DSH's own identities.
const routes = [
  ['commands', 'agent', 'agentConnectCommandOwner', 'agentConnectCommands'],
  ['goals', 'agent', 'agentConnectGoalOwner', 'agentConnectGoals'],
  ['forgePanel', 'session', 'agentConnectForgeSession', 'agentConnectForgePanel'],
  ['workspaceFiles', 'workspaceFileScope', 'agentConnectFileScope', 'agentConnectFiles'],
  ['terminal', 'agent', 'agentConnectTerminalOwner', 'terminalController'],
];

export function forgeRegistry(original, terminalOwner) {
  const local = original.local;
  const lookups = original.lookups;
  return {
    local: {
      ...local,
      get(key) {
        const d = local.get(key);
        if (d?.namespace==='sessionAutoResume' && d.service==='sessionAutoResume' &&
            (key==='sessionAutoResume/watch' || key==='sessionAutoResume/decide')) return {...d,service:'agentConnectRecovery'};
        if (key === 'skills/list' && d?.service === 'sessionSkillCatalog')
          return { ...d, service: 'agentConnectSkills' };
        const route = routes.find(([namespace]) => namespace === d?.namespace);
        if (!route || !d.parameters.some((p) => p.lookup === route[1])) return d;
        const [, originalLookup, lookup, service] = route;
        return {
          ...d,
          service,
          parameters: d.parameters.map((p) => (p.lookup === originalLookup ? { ...p, lookup } : p)),
        };
      },
    },
    lookups: {
      ...lookups,
      get(key) {
        const route = routes.find((r) => r[2] === key);
        if (!route) return lookups.get(key);
        const session = lookups.get(route[1]);
        if (!session) return undefined;
        return {
          ...session,
          resolve: (id, ...args) =>
            typeof id === 'string' && id.startsWith('agent-connect-')
              ? route[0] === 'terminal'
                ? terminalOwner?.(id)
                : id
              : session.resolve(id, ...args),
        };
      },
    },
    contexts: original.contexts,
    resources: original.resources,
  };
}

export const reusable = true;
export function apply(ctx, config) {
  if (config?.gateway) {
    ctx.inject(['agentConnectForgeTypes'], (c) => {
      c.provide('typert', c.agentConnectForgeTypes);
    });
  } else {
    ctx.inject(['typert'], (c) => {
      c.provide(
        'agentConnectForgeTypes',
        forgeRegistry(c.typert, (id) => c.get('agentConnect')?.terminalOwner(id)),
      );
    });
  }
}

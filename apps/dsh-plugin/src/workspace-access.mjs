// The native DSH terminal is a local shell. A background process reported
// by a remote Agent never grants a terminal on this Mac.
const localProviders = new Set(['claude', 'codex-local', 'kimi-local', 'opencode', 'hermes-local']);
export function workspaceAccess(row, origin, workspaceFiles) {
  const cwd = row?.cwd;
  const project = !!origin?.online && cwd?.startsWith('/') && cwd !== '/';
  const local = !!project && origin.local === true && localProviders.has(origin.provider);
  return {
    terminal: local,
    files: local || (!!project && !origin.local && workspaceFiles === true),
  };
}

// Adapt only Agento's callers. DSH's own tabs already use the matching
// generated client and must keep their original host and location.
export function workspaceClient(ctx) {
  const files = ctx.remote.workspaceFiles;
  const descriptor = ctx.typert.remotes.get('workspaceFiles/list');
  if (!descriptor?.parameters.some(p => p.name === 'location')) return files;
  return {
    list(id, parent, signal) {
      const cwd = ctx.sessions.list.getSnapshot().byId[id]?.cwd;
      if (!cwd?.startsWith('/') || cwd === '/') return { ok: true, value: { entries: [] } };
      const path = parent.startsWith('/') ? parent : parent ? cwd.replace(/\/$/, '') + '/' + parent : cwd;
      return files.list(id, { path }, signal);
    },
    readBytes(id, path, options, signal) {
      return files.readBytes(id, { path }, options, signal);
    },
  };
}

// Scope native guide visibility to the originating session, including
// when two sessions keep panes mounted at the same time.
export function guideRules(id, access) {
  const hidden = ['terminal', 'files'].filter(kind => !access[kind]);
  if (!hidden.length) return '';
  return hidden.map(kind =>
    '[data-sidebar-right-session="' + CSS.escape(id) + '"] [data-sidebar-right-guide] > :has([data-sidebar-right-guide-entry="' + kind + '"])',
  ).join(',') + '{display:none!important}';
}

// The native DSH terminal is a local shell. A background process reported
// by a remote Agent never grants a terminal on this Mac.
const localProviders = new Set(['claude', 'codex-local', 'kimi-local', 'opencode', 'qwen-local', 'hermes-local']);
export function workspaceAccess(row, origin, workspaceFiles) {
  const cwd = row?.cwd;
  const project = !!origin?.online && cwd?.startsWith('/') && cwd !== '/';
  const local = !!project && origin.local === true && localProviders.has(origin.provider);
  return {
    terminal: local,
    files: local || (!!project && !origin.local && workspaceFiles === true),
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

// Single registry for the native UI, mobile actions and paired desktops.
// Transport never accepts a method name or URL. Each adapter validates its own payload.
export const reads = new Set([
  'search',
  'discover',
  'context',
  'usage',
  'branches',
  'artifacts',
  'artifactBytes',
  'items',
  'changes',
  'file',
  'timeline',
  'realtime',
  'voices',
  'attachments',
  'plugins',
  'occurrences',
  'wait',
]);
export const writes = new Set([
  'pauseGoal',
  'resumeGoal',
  'clearGoal',
  'continue',
  'reload',
  'retryWorktree',
  'cancelWorktree',
  'useLocal',
  'recreateWorktree',
  'oauth',
  'authComplete',
  'authCancel',
]);
const internal = new Set([
  'queue',
  'promote',
  'resumeQueue',
  'remove',
  'edit',
  'reorder',
  'start',
  'enqueue',
  'configure',
  'getGoal',
  'setGoal',
  'completeGoal',
  'approvedPlan',
  'recovery',
  'accountTotals',
]);
const management = new Set(['oauth', 'authComplete', 'authCancel']);
const fileReads = new Set(['artifacts', 'artifactBytes', 'changes', 'file', 'attachments']);
export function permittedNative(op: string, write: boolean, files: boolean, manage: boolean) {
  if (management.has(op)) return manage && write;
  if (fileReads.has(op)) return files;
  if (reads.has(op)) return write || ['timeline', 'occurrences', 'branches'].includes(op);
  return write && (writes.has(op) || internal.has(op));
}

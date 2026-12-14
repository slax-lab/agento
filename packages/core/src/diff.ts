// Parses unified diffs (git or Codex patch output) into per-file summaries.
export type DiffFile = { path: string; oldPath?: string; kind: 'add' | 'delete' | 'update' | 'rename'; additions: number; deletions: number; patch: string };
const strip = (value: string) => value.replace(/^"|"$/g, '').replace(/^[ab]\//, '');
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []; let current: DiffFile | undefined; let lines: string[] = [];
  const flush = () => { if (current) { current.patch = lines.join('\n'); files.push(current); } current = undefined; lines = []; };
  for (const line of (text || '').split('\n')) {
    const header = /^diff --git (\S+|"[^"]+") (\S+|"[^"]+")$/.exec(line);
    if (header) { flush(); current = { path: strip(header[2]), oldPath: strip(header[1]), kind: 'update', additions: 0, deletions: 0, patch: '' }; lines.push(line); continue; }
    if (!current && line.startsWith('--- ')) { current = { path: '', kind: 'update', additions: 0, deletions: 0, patch: '' }; }
    if (!current) continue;
    lines.push(line);
    if (line.startsWith('new file mode')) current.kind = 'add';
    else if (line.startsWith('deleted file mode')) current.kind = 'delete';
    else if (line.startsWith('rename to ')) { current.kind = 'rename'; current.path = line.slice(10); }
    else if (line.startsWith('+++ ')) { const p = line.slice(4).trim(); if (p !== '/dev/null') current.path = strip(p); }
    else if (line.startsWith('--- ')) { const p = line.slice(4).trim(); if (p === '/dev/null') current.kind = 'add'; else if (!current.oldPath) current.oldPath = strip(p); }
    else if (line.startsWith('+') && !line.startsWith('+++')) current.additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) current.deletions++;
  }
  flush();
  for (const f of files) { if (!f.path) f.path = f.oldPath || '未命名文件'; if (f.kind === 'update' && f.oldPath && f.oldPath !== f.path) f.kind = 'rename'; if (f.oldPath === f.path) delete f.oldPath; }
  return files;
}
// Codex fileChange items carry per-file diffs without git headers.
export function fileChangeDiffs(changes: { path: string; kind?: any; diff?: string }[] = []): DiffFile[] {
  return changes.map(c => {
    const kind = c.kind?.type === 'add' ? 'add' : c.kind?.type === 'delete' ? 'delete' : c.kind?.move_path || c.kind?.movePath ? 'rename' : 'update';
    const body = (c.diff || '').split('\n');
    return { path: c.kind?.move_path || c.kind?.movePath || c.path, ...(c.kind?.move_path || c.kind?.movePath ? { oldPath: c.path } : {}), kind, additions: body.filter(l => l.startsWith('+') && !l.startsWith('+++')).length, deletions: body.filter(l => l.startsWith('-') && !l.startsWith('---')).length, patch: c.diff || '' };
  });
}
export function diffTotals(files: DiffFile[]) { return files.reduce((t, f) => ({ files: t.files + 1, additions: t.additions + f.additions, deletions: t.deletions + f.deletions }), { files: 0, additions: 0, deletions: 0 }); }

// Minimal line diff between two texts, as unified hunks (no context trimming
// beyond 3 lines). Used for agents that report old/new text instead of patches.
export function textPatch(oldText: string, newText: string): string {
  // Empty text has no lines (split would yield one empty line).
  const a = oldText ? oldText.split('\n') : [], b = newText ? newText.split('\n') : [];
  if (a.length * b.length > 4_000_000) return [...a.map(l => '-' + l), ...b.map(l => '+' + l)].join('\n');
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops: string[] = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { ops.push(' ' + a[i]); i++; j++; }
    else if (i < a.length && (j >= b.length || dp[i + 1][j] >= dp[i][j + 1])) { ops.push('-' + a[i]); i++; }
    else { ops.push('+' + b[j]); j++; }
  }
  const keep = ops.map((op, k) => op[0] !== ' ' || ops.slice(Math.max(0, k - 3), k + 4).some(o => o[0] !== ' '));
  const out: string[] = []; let gap = false;
  ops.forEach((op, k) => { if (keep[k]) { if (gap) out.push('@@'); gap = false; out.push(op); } else gap = true; });
  return (out[0] === '@@' ? '' : '@@\n') + out.join('\n');
}
type Change = { path: string; kind: { type: 'add' | 'update' | 'delete'; move_path?: null }; diff: string };
// Claude Code file tools: Edit / MultiEdit (old_string → new_string) and Write.
export function claudeChanges(name: string, input: any): Change[] {
  const path = input?.file_path || input?.path; if (typeof path !== 'string') return [];
  if (name === 'Write') return [{ path, kind: { type: 'add', move_path: null }, diff: textPatch('', String(input.content ?? '')) }];
  if (name === 'Edit') return [{ path, kind: { type: 'update', move_path: null }, diff: textPatch(String(input.old_string ?? ''), String(input.new_string ?? '')) }];
  if (name === 'MultiEdit' && Array.isArray(input.edits)) return [{ path, kind: { type: 'update', move_path: null }, diff: input.edits.map((e: any) => textPatch(String(e.old_string ?? ''), String(e.new_string ?? ''))).join('\n') }];
  return [];
}

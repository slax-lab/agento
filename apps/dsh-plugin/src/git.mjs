import { createHash } from 'node:crypto';
import { parseUnifiedDiff, fileChangeDiffs } from '@agento/core/diff';

export function turnFiles(turn, diff) {
  const files = diff ? parseUnifiedDiff(diff) : [];
  return files.length
    ? files
    : turn.items.flatMap((item) =>
        item.type === 'file_change' && Array.isArray(item.changes) ? fileChangeDiffs(item.changes) : [],
      );
}
function comparison(file) {
  const path = file.path,
    display = path,
    patch = file.patch || '';
  if (/^Binary files |^GIT binary patch/m.test(patch)) return { kind: 'binary', path, display };
  if (Buffer.byteLength(patch) > 512 * 1024) return { kind: 'oversized', path, display };
  const hunks = [];
  let hunk;
  for (const line of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header || line === '@@') {
      hunk = {
        oldStart: Number(header?.[1] ?? 1),
        newStart: Number(header?.[3] ?? 1),
        oldLines: 0,
        newLines: 0,
        lines: [],
      };
      hunks.push(hunk);
    } else if (/^[+ -]/.test(line)) {
      if (!hunk && (/^[+-]{3} /.test(line) || patch.startsWith('diff --git'))) continue;
      if (!hunk) {
        hunk = { oldStart: 1, newStart: 1, oldLines: 0, newLines: 0, lines: [] };
        hunks.push(hunk);
      }
      hunk.lines.push(line);
      if (line[0] !== '+') hunk.oldLines++;
      if (line[0] !== '-') hunk.newLines++;
    }
  }
  return {
    kind: 'text',
    path,
    display,
    before: file.kind !== 'add',
    after: file.kind !== 'delete',
    coarse: false,
    hunks,
  };
}
export function review(files, turn) {
  const diffs = files.map(comparison);
  const rows = files.map((file, i) => ({
    path: file.path,
    display: file.path,
    added: file.additions,
    deleted: file.deletions,
    ...(diffs[i].kind !== 'text' && { [diffs[i].kind]: true }),
  }));
  return {
    summary: {
      turn,
      files: rows,
      total: rows.length,
      added: rows.reduce((n, f) => n + f.added, 0),
      deleted: rows.reduce((n, f) => n + f.deleted, 0),
    },
    diffs,
  };
}
export class GitReviews {
  constructor(source) {
    this.source = source;
  }
  at(id, seq) {
    if (!this.source.rows.has(id)) return;
    const h = this.source.threads.get(id)?.history;
    const event = h?.records[seq - h.base];
    if (event?.type !== 'workspace/changes') return;
    const n = event.data.turn;
    const turn = h.turnFor(n);
    if (turn) return review(turnFiles(turn, h.conversation.diffs?.[turn.turn_id]), n);
  }
}

// Only translate the device's wire patch. Forge owns the file tree, views and review UI.
export function forgeDiff(result, base) {
  const files = parseUnifiedDiff(result.diff).map((file) => {
    const diff = comparison(file);
    return {
      path: file.path,
      previousPath: file.oldPath || null,
      status: { add: 'added', delete: 'deleted', rename: 'renamed', update: 'modified' }[file.kind],
      binary: diff.kind === 'binary',
      oversized: diff.kind === 'oversized',
      untracked: result.untracked?.includes(file.path) || false,
      additions: file.additions,
      deletions: file.deletions,
      hunks: diff.hunks || [],
      layer: 'implementation',
      digest: createHash('sha256').update(file.patch).digest('hex').slice(0, 32),
    };
  });
  if (result.diff?.trim() && !files.length) throw Error('远端补丁格式无法解析');
  return { files, base, omitted: Math.max(0, (result.changedCount ?? files.length) - files.length) };
}

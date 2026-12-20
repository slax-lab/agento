import { createHash } from 'node:crypto';
import { parseUnifiedDiff, fileChangeDiffs, textPatch } from '@agento/core/diff';

// Kimi Web reports file mutations as tool results. Ignore proposed,
// cancelled and failed edits. A write alone does not prove a new file.
export function mutation(item) {
  if (item.type !== 'tool_call' || item.error || !['completed','success','succeeded'].includes(item.outcome || item.status)) return;
  const name = item.name;
  if (!['WriteFile','StrReplaceFile','Write','Edit','write','edit','write_file','patch'].includes(name)) return;
  let input = item.input ?? item.input_text;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { return; }
  }
  const path=input?.path || input?.file_path || input?.filePath;
  if (typeof path!=='string' || !path.trim() || /[\x00-\x1f]/.test(path)) return;
  if (['WriteFile','Write','write','write_file'].includes(name) && typeof input.content==='string')
    return {name:'write',args:{file_path:path,content:input.content}};
  const edits = Array.isArray(input.edit) ? input.edit : [input.edit || input];
  if(!edits.length || edits.some(e=>!e || typeof e.old_string!=='string'||typeof e.new_string!=='string'))return;
  return {name:'edit',args:{...edits[0],file_path:path},edits};
}
function itemChanges(item) {
  if (Array.isArray(item.acpDiffs)) {
    if (item.outcome !== 'completed' || item.error) return [];
    return item.acpDiffs.filter(d => d.oldText !== d.newText).flatMap(({path,oldText,newText}) => {
      const old = oldText ?? '';
      const lines = s => s.replace(/\n$/, '');
      const kind = oldText == null ? 'add' : 'update';
      if (old.length + newText.length > 512 * 1024)
        return [{path,kind,oversized:true,additions:0,deletions:0}];
      const diff = !old && newText ? '+' + lines(newText).replaceAll('\n','\n+')
        : old && !newText ? '-' + lines(old).replaceAll('\n','\n-')
        : textPatch(lines(old),lines(newText));
      return fileChangeDiffs([{path,kind:{type:kind},diff}]);
    });
  }
  if (item.type==='file_change' && Array.isArray(item.changes) &&
      !['failed','declined','cancelled','interrupted','running'].includes(item.outcome || item.status))
    return fileChangeDiffs(item.changes);
  const edit = mutation(item);
  if (!edit?.edits) return [];
  const patch=edit.edits.map(e=>textPatch(e.old_string,e.new_string)).filter(Boolean).join('\n');
  return patch?fileChangeDiffs([{path:edit.args.file_path,diff:patch}]):[];
}
export function turnFiles(turn, diff) {
  const files = diff ? parseUnifiedDiff(diff) : [];
  return files.length
    ? files
    : turn.items.flatMap(itemChanges);
}
function comparison(file) {
  const path = file.path,
    display = path,
    patch = file.patch || '';
  if (/^Binary files |^GIT binary patch/m.test(patch)) return { kind: 'binary', path, display };
  if (file.oversized || Buffer.byteLength(patch) > 512 * 1024) return { kind: 'oversized', path, display };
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
  // A status entry without a patch is still a change. Mark its content
  // unavailable rather than manufacturing a patch or opening a partial one.
  const incomplete = new Set(result.incomplete || []);
  for (const file of files) {
    if (!incomplete.delete(file.path)) continue;
    file.oversized = true;
    file.hunks = [];
  }
  for (const path of incomplete) {
    if (!path || path.startsWith('/') || path.split('/').includes('..')) continue;
    const untracked = result.untracked?.includes(path) || false;
    files.push({path, previousPath:null, status:untracked?'added':'modified',
      binary:false, oversized:true, untracked, additions:0, deletions:0, hunks:[],
      layer:'implementation',digest:createHash('sha256').update(path).digest('hex').slice(0,32)});
  }
  if (result.diff?.trim() && !files.length) throw Error('远端补丁格式无法解析');
  return { files, base, omitted: Math.max(0, (result.changedCount ?? files.length) - files.length) };
}

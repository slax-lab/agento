import { forwardingPeer, sourceAgent } from '@agento/core/agent-profiles';
import { visibleItem } from '@agento/core/kimi-progress';
import { deviceOnline } from '@agento/core/presence';
import { splitMedia, viewedImage } from '@agento/core/media';
import { answeredQuestions, visibleReplies } from '@agento/core/questions';
import type { Sidebar } from '@agento/transport/mobile';
import type { HubDevice, HubSnapshot, HubSession } from '@agento/core/hub';
import type { Conversation, Item, Turn } from '@agento/core/kimi';

export function fileReference(link: string) {
  // Malformed percent escapes can be literal filename characters.
  try { return decodeURIComponent(link); } catch { return link; }
}

export function previewImageType(path: string, mime = '') {
  if (mime.startsWith('image/') && !mime.includes('svg')) return mime;
  if (mime && mime !== 'application/octet-stream') return '';
  const suffix = path.match(/\.(png|jpe?g|gif|webp|bmp|heic|avif)$/i)?.[1].toLowerCase();
  return suffix ? 'image/' + (suffix === 'jpg' ? 'jpeg' : suffix) : '';
}

export function agentBrand(id = '') { const value = id.toLowerCase(); return ['codex', 'kimi', 'claude', 'deepseek', 'opencode', 'hermes', 'openclaw', 'qwen', 'cursor'].find(name => value.includes(name)) || id; }
export function agentName(id = '') { return ({ codex: 'Codex', kimi: 'Kimi Code', claude: 'Claude Code', deepseek: 'DeepSeek', opencode: 'OpenCode', hermes: 'Hermes', openclaw: 'OpenClaw', qwen: 'Qwen Code', cursor: 'Cursor' } as Record<string, string>)[agentBrand(id)] || id || 'Agent'; }
export type ForwardingPeer = {
  id: string;
  label: string;
  online: boolean;
  write?: boolean;
  agents?: { provider: string; online: boolean; write?: boolean }[];
  provider?: string;
};
export function forwardingRows(peer: ForwardingPeer) {
  const agents = peer.agents ?? (peer.provider ? [{provider:peer.provider,online:peer.online}] : []);
  return agents.map(agent => ({
    provider: agent.provider,
    title: agentName(agent.provider),
    value: (agent.write ?? peer.write) ? '可执行' : '仅浏览',
    detail: peer.online && !agent.online ? 'Agent 离线' : undefined,
  }));
}

export function deviceName(name: string) {
  return name.replace(/^(?:Codex|Kimi(?: Code)?|Claude(?: Code)?|DeepSeek(?: Harness)?|DSH)\s*·\s*/i, '').replace(/\s*·\s*(?:Codex|Kimi(?: Code)?|Claude(?: Code)?|DeepSeek(?: Harness)?|DSH)$/i, '').replace(/\.local$/i, '') || name;
}
export const projectName = (path: string) => path.replace(/\/$/, '').split('/').pop() || '未指定项目';
export type ListGrouping = 'recent' | 'device' | 'project' | 'agent';
export type FocusFilter = 'attention' | 'failed' | 'running' | 'unread';
export type ListFilter = { sidebar?: Sidebar; focus?: FocusFilter; scope: string; running: boolean; unread: boolean; search: string };
export type SessionSection = { id: string; title: string; data: HubSession[]; folder?: { pinned: boolean } };
// Expo UI recycles an entire section when its data array changes identity.
// Reuse unaffected sections across list patches, including status-only refreshes.
export function createSectionView() {
  let previous: SessionSection[] = [];
  return (snapshot: HubSnapshot, filter: ListFilter, grouping: ListGrouping) => {
    const old = new Map(previous.map(s => [s.id, s]));
    const next = sessionSections(snapshot, filter, grouping).map(s => {
      const prior = old.get(s.id);
      return prior && prior.title === s.title && prior.folder?.pinned === s.folder?.pinned && prior.data.length === s.data.length &&
        s.data.every((row, i) => prior.data[i] === row) ? prior : s;
    });
    if (previous.length !== next.length || next.some((s, i) => previous[i] !== s)) previous = next;
    return previous;
  };
}
export function matchesFocus(s: HubSession, focus: FocusFilter) {
  switch (focus) {
    case 'attention': return s.needsAttention;
    case 'failed': return !!s.completionFailed && !s.isRunning && !s.needsAttention;
    case 'running': return s.isRunning && !s.needsAttention;
    case 'unread': return !!s.unread;
  }
}
export function hostKey(d: HubDevice) {
  if (d.provider === 'relay') return 'host/relay/' + forwardingPeer(d.remoteId);
  if (d.remoteId === 'localhost') return 'host/local';
  const name = /^([^./]+)\.local\.?$/i.exec(d.name)?.[1];
  return name ? 'host/bonjour/' + name.toLowerCase() : 'host/device/' + d.id;
}
export function hostLabels(devices: HubDevice[]) {
  const labels = new Map<string, string>(), seen = new Map<string, number>();
  for (const d of devices) {
    const key = hostKey(d);
    if (labels.has(key)) continue;
    const title = d.remoteId === 'localhost' ? '本机' : deviceName(d.name) || '远程设备';
    labels.set(key, title);
    seen.set(title, (seen.get(title) || 0) + 1);
  }
  for (const d of devices) {
    const key = hostKey(d), title = labels.get(key)!;
    if (seen.get(title)! > 1 && key !== 'host/local') labels.set(key, title + ' · ' + agentName(sourceAgent(d)) + ' ' + d.remoteId.slice(-5));
  }
  return labels;
}
export function inScope(s: HubSession, scope: string, devices: Map<string, HubDevice>) {
  const d = devices.get(s.deviceId);
  return scope === 'all' || s.provider === scope || sourceAgent(s) === scope || s.deviceId === scope || (d && hostKey(d) === scope);
}
export function sessionSections(snapshot: HubSnapshot, filter: ListFilter, grouping: ListGrouping): SessionSection[] {
  const devices = new Map(snapshot.devices.map(d => [d.id, d])), labels = hostLabels(snapshot.devices);
  const terms = filter.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const folders = filter.sidebar?.folders || [], membership = new Map<string, string>();
  for (const f of folders) for (const id of f.members) membership.set(id, f.name);
  const rows = snapshot.sessions.filter(s => {
    if ((filter.focus && !matchesFocus(s, filter.focus)) || (filter.running && !s.isRunning && !s.needsAttention) ||
        (filter.unread && !s.unread) || !inScope(s, filter.scope, devices)) return false;
    if (!terms.length) return true;
    const d = devices.get(s.deviceId);
    const haystack = [s.title, s.preview, s.cwd, s.remoteId, agentName(sourceAgent(s)), d?.name, d && labels.get(hostKey(d)), membership.get(s.id)].join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
  const showEmpty = filter.scope === 'all' && !filter.focus && !filter.running && !filter.unread;
  if (!filter.sidebar) return baseSections(rows, devices, labels, grouping);
  const remaining = new Map(rows.map(s => [s.id, s]));
  const take = (ids: string[]) => ids.flatMap(id => { const row = remaining.get(id); return row && remaining.delete(id) ? [row] : []; });
  const pinned = take(filter.sidebar.pins);
  const top: SessionSection[] = pinned.length ? [{ id: 'pins', title: '置顶', data: pinned }] : [], rest: SessionSection[] = [];
  for (const f of folders) {
    const members = take(f.members).sort((a,b) => (b.userMessageAt || b.updatedAt).localeCompare(a.userMessageAt || a.updatedAt));
    // A folder exists before it contains a visible conversation. The Mac
    // can also have native-only members or ones outside the cached page.
    if (members.length || (showEmpty && (!terms.length || (!f.members.length && terms.every(t => f.name.toLowerCase().includes(t)))))) {
      (f.pinned ? top : rest).push({ id: 'folder/' + f.id, title: f.name, folder: { pinned: f.pinned }, data: members });
    }
  }
  return [...top, ...baseSections([...remaining.values()], devices, labels, grouping), ...rest];
}
export type DisplaySection = SessionSection & { key: string; count: number; collapsed: boolean };
export function displayGroups(sections: SessionSection[], collapsed: ReadonlySet<string>): DisplaySection[] {
  return sections.map(section => {
    const count = section.data.length;
    const closed = count > 0 && collapsed.has(section.id);
    return { ...section, key: section.id, count, collapsed: closed, data: closed ? [] : section.data };
  });
}

export function toggleGroup(previous: ReadonlySet<string>, id: string) {
  const next = new Set(previous);
  if (!next.delete(id)) next.add(id);
  return next;
}

function baseSections(rows: HubSession[], devices: Map<string, HubDevice>, labels: Map<string, string>, grouping: ListGrouping) {
  if (grouping === 'recent') {
    const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), day = 86400000;
    const buckets: SessionSection[] = [{ id: 'today', title: '今天', data: [] }, { id: 'yesterday', title: '昨天', data: [] }, { id: 'week', title: '最近 7 天', data: [] }, { id: 'earlier', title: '更早', data: [] }];
    for (const s of rows) { const at = Date.parse(s.userMessageAt || s.updatedAt) || 0; buckets[at >= today ? 0 : at >= today - day ? 1 : at >= today - 7 * day ? 2 : 3].data.push(s); }
    return buckets.filter(b => b.data.length);
  }
  const groups = new Map<string, SessionSection>();
  for (const s of rows) {
    const d = devices.get(s.deviceId), host = d ? hostKey(d) : s.deviceId;
    const label = labels.get(host) || '远程设备';
    const project = s.cwd.startsWith('/') && s.cwd !== '/' ? projectName(s.cwd.replace(/\/+$/, '')) : '';
    const key = grouping === 'agent' ? 'agent/' + (d?.remoteId ? d.id : agentBrand(sourceAgent(s))) :
      grouping === 'device' ? host : 'project/' + (d ? project.toLowerCase() : s.deviceId + '/' + s.cwd);
    const title = grouping === 'agent' ? agentName(sourceAgent(s)) + (d && d.remoteId !== 'localhost' ? ' · ' + label : '') :
      grouping === 'device' ? label : project || '其他对话';
    if (!groups.has(key)) groups.set(key, { id: key, title, data: [] });
    groups.get(key)!.data.push(s);
  }
  const result = [...groups.values()];
  if (grouping === 'agent') {
    const counts = new Map<string, number>();
    for (const g of result) counts.set(g.title, (counts.get(g.title) || 0) + 1);
    for (const g of result) {
      if (counts.get(g.title)! > 1) g.title += ' · ' + (devices.get(g.data[0].deviceId)?.remoteId || g.id).slice(-6);
      if (g.data.every(s => deviceOnline(devices.get(s.deviceId)) === false)) g.title += ' · 离线';
    }
  }
  if (grouping !== 'project') result.sort((a,b) => Number(b.id === 'host/local') - Number(a.id === 'host/local') || a.title.localeCompare(b.title, 'zh'));
  return result;
}
export function relativeTime(value: string, now = Date.now()) {
  const at = Date.parse(value); if (!Number.isFinite(at)) return '';
  const seconds = (now - at) / 1000, date = new Date(at), today = new Date(now);
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (date.toDateString() === today.toDateString()) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (new Date(now - 86400000).toDateString() === date.toDateString()) return '昨天';
  return date.getFullYear() === today.getFullYear() ? `${date.getMonth() + 1}月${date.getDate()}日` : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}
export type TranscriptRow = { id: string; kind: 'user' | 'reply' | 'activity'; items: Item[]; turn: string; running: boolean; last: boolean; header?: boolean; opener?: boolean };
const activity = (item: Item) => !['assistant_message', 'user_message'].includes(item.type) || /^::browser-complete\{/.test(item.text || '');
const rowKind = (item: Item) => item.type === 'user_message' ? 'user' : activity(item) ? 'activity' : 'reply';
// Rows are memoised per turn: an unchanged Turn object yields the same row objects,
// so a streaming reply re-renders only the rows of the running turn.
const turnRows = new WeakMap<Turn, TranscriptRow[]>();
export function transcriptRows(conversation: Pick<Conversation, 'turns'>): TranscriptRow[] {
  const result: TranscriptRow[] = [];
  for (const turn of conversation.turns) {
    let rows = turnRows.get(turn);
    if (!rows) {
      rows = []; let group: TranscriptRow | undefined;
      const opener = turn.kind !== 'system' && turn.status !== 'running' ? turn.items.find(i => i.type === 'user_message') : undefined;
      for (const raw of turn.items) {
        const item = visibleItem(raw);
        if (!item) continue;
        const kind = rowKind(item);
        if (kind === 'activity' && group?.kind === kind) group.items.push(item);
        else { group = { id: `${turn.turn_id}/${item.item_id}`, kind, ...(opener === raw && raw.placement !== 'steer' && { opener: true }), items: [item], turn: turn.turn_id, running: false, last: false }; rows.push(group); }
      }
      if (group) { group.running = turn.status === 'running'; group.last = true; }
      turnRows.set(turn, rows);
    }
    result.push(...rows);
  }
  return result;
}

// Per screen. Most stream patches replace the final item in an otherwise
// identical turn. Keep even that turn's prompt and earlier tool rows mounted.
export function createTranscriptView() {
  const headed = new WeakMap<TranscriptRow, TranscriptRow>();
  let previous: Turn[] = [], rows: TranscriptRow[] = [];
  return (turns: Turn[] = []) => {
    if (turns === previous) return rows;
    const before = previous.at(-1), tail = turns.at(-1);
    const raw = tail?.items.at(-1), item = raw && visibleItem(raw), last = rows[0];
    if (tail && before && last && item && tail.turn_id === before.turn_id &&
        tail.status === before.status && item.item_id === before.items.at(-1)?.item_id &&
        last.items.at(-1)?.item_id === item.item_id && rowKind(item) === last.kind && turns.length === previous.length &&
        tail.items.length === before.items.length &&
        turns.every((t, i) => i === turns.length - 1 || previous[i] === t) &&
        tail.items.every((it, i) => i === tail.items.length - 1 || before.items[i] === it)) {
      rows = rows.slice();
      rows[0] = { ...last, items: [...last.items.slice(0, -1), item] };
    } else {
      const next = transcriptRows({ turns });
      for (let i = 1; i < next.length; i++) {
        if (next[i].kind === 'reply' && next[i - 1].kind === 'user') {
          const row = next[i];
          if (!headed.has(row)) headed.set(row, { ...row, header: true });
          next[i] = headed.get(row)!;
        }
      }
      // Insertion, deletion and regrouping change turn identity. Preserve
      // memoized row props wherever membership and presentation are identical.
      const old = new Map(rows.map(r => [r.id, r]));
      rows = next.reverse().map(row => {
        const prior = old.get(row.id);
        return prior && prior.kind === row.kind && prior.turn === row.turn &&
          prior.header === row.header && prior.opener === row.opener && prior.last === row.last &&
          prior.running === row.running && prior.items.length === row.items.length &&
          prior.items.every((item, i) => item === row.items[i]) ? prior : row;
      });
    }
    previous = turns;
    return rows;
  };
}
// Text is supplied by the desktop client. Do not strip wrappers, attachments or whitespace.
export function promptText(text = '') { return text; }
export function toolInput(item: Item) { return item.input != null ? typeof item.input === 'string' ? item.input : JSON.stringify(item.input, null, 2) : item.input_text || ''; }
export function toolSummary(item: Item) {
  try { const args = typeof item.input === 'object' ? item.input : JSON.parse(toolInput(item)); return String(args.command || args.cmd || args.path || args.file_path || args.description || '').split('\n')[0].slice(0,140); } catch { return toolInput(item).split('\n')[0].slice(0,140); }
}
export type MarkdownBlock = { type: 'code'; language: string; text: string } | { type: 'text'; text: string };
export function markdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []; let prose: string[] = [], code: string[] | null = null, language = '';
  const flush = () => { if (prose.length) { blocks.push({ type: 'text', text: prose.join('\n') }); prose = []; } };
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { if (code) { blocks.push({ type: 'code', language, text: code.join('\n') }); code = null; } else { flush(); language = line.trim().slice(3).trim(); code = []; } }
    else if (code) code.push(line); else prose.push(line);
  }
  if (code) blocks.push({ type: 'code', language, text: code.join('\n') }); flush(); return blocks;
}

export type ActivityKind = 'thinking' | 'read' | 'search' | 'command' | 'edit' | 'app' | 'web' | 'agent' | 'note' | 'other';
const toolSets: [ActivityKind, string[]][] = [
  ['command', ['终端', 'Bash', 'bash', 'Shell', 'shell', 'exec', 'exec_command', 'run_shell_command', 'execute_bash', 'local_shell']],
  ['read', ['Read', 'read_file', 'ReadFile', 'ReadMediaFile', 'imageView', 'view_image', 'read', 'list_attachments', 'LS', 'ls']],
  ['search', ['Grep', 'Glob', 'grep_search', 'file_search', 'Search', 'codebase_search', 'find']],
  ['web', ['webSearch', 'WebSearch', 'web_search', 'WebFetch', 'FetchURL', 'fetch', 'tavily_search']],
  ['edit', ['Write', 'Edit', 'MultiEdit', 'str_replace', 'fs_write', 'apply_patch', 'write_file', 'edit_file']],
  ['note', ['NotifyUser', 'TodoList', 'TodoWrite', 'update_plan', 'contextCompaction', 'sleep', 'WaitFor', 'TaskOutput', 'TaskStop', 'TaskList']],
];
export function activityKind(item: Item): ActivityKind {
  if (item.type === 'reasoning') return 'thinking';
  if (item.type === 'plan') return 'note';
  if (item.type === 'file_change') return 'edit';
  if (item.type === 'subagent') return 'agent';
  const name = String(item.name || ''), short = name.split('__').pop() || name;
  for (const [kind, names] of toolSets) if (names.includes(short)) return kind;
  if (short.startsWith('tavily') || short.startsWith('browser')) return 'web';
  if (short === 'js' || short.startsWith('computer') || name.includes('kimi-cu')) return 'app';
  if (['Agent', 'Task', 'spawn_agent'].includes(short)) return 'agent';
  return 'other';
}
const summaries: Record<ActivityKind, (n: number) => string> = { thinking: () => '思考过程', read: n => `查看了 ${n} 个文件`, search: n => `搜索了 ${n} 次`, command: n => `运行了 ${n} 条命令`, edit: n => `编辑了 ${n} 个文件`, app: n => `操作了 ${n} 次应用`, web: n => `浏览了 ${n} 个网页`, agent: n => `调用了 ${n} 次子 Agent`, note: n => `更新了 ${n} 次进度`, other: n => `执行了 ${n} 次工具调用` };
const progressive: Record<ActivityKind, string> = { thinking: '正在思考', read: '正在查看文件', search: '正在搜索', command: '正在运行命令', edit: '正在编辑文件', app: '正在操作应用', web: '正在浏览网页', agent: '正在协作', note: '正在更新进度', other: '正在调用工具' };
const order: ActivityKind[] = ['read', 'search', 'command', 'edit', 'app', 'web', 'agent', 'note', 'other'];
export function activitySummary(items: Item[], running: boolean) {
  const steps = items.filter(i => i.type !== 'reasoning' || (i.text || '').trim() || i.status === 'running');
  const counts = new Map<ActivityKind, number>();
  for (const item of steps) if (item.status !== 'running' || !running) { const kind = activityKind(item); counts.set(kind, (counts.get(kind) || 0) + 1); }
  const done = order.filter(k => counts.has(k)).slice(0, 3).map(k => summaries[k](counts.get(k)!)).join(' · ') || summaries.thinking(1);
  if (!running) return done;
  const live = steps.findLast(i => i.status === 'running'), now = live ? progressive[activityKind(live)] : '正在思考';
  return done === summaries.thinking(1) ? now : `${now} · 已${done}`;
}
export function activityIcon(kind: ActivityKind) {
  return ({ thinking: 'lightbulb', read: 'doc', search: 'magnify', command: 'terminal', edit: 'edit', app: 'display', web: 'globe', agent: 'person2', note: 'checklist', other: 'wrench' } as const)[kind];
}
export function activityTitle(item: Item) {
  if (item.type === 'reasoning') return item.status === 'running' ? '正在思考' : '思考过程';
  if (item.type === 'file_change') return '编辑';
  if (item.type === 'plan') return '执行计划';
  if (item.type === 'subagent') return '协作 Agent';
  const name = String(item.name || '工具'), short = name.split('__').pop() || name;
  if (short === 'js') return '运行脚本';
  return ({ command: '运行', read: '查看', search: '搜索', edit: '编辑', app: '操作应用', web: /search/i.test(name) ? '网页搜索' : '打开网页', agent: '协作 Agent', thinking: '思考过程', note: ({ NotifyUser: '汇报进度', TodoList: '更新待办', TodoWrite: '更新待办', update_plan: '更新计划', contextCompaction: '压缩上下文', sleep: '等待', WaitFor: '等待任务' } as Record<string, string>)[short] || short, other: short } as Record<ActivityKind, string>)[activityKind(item)];
}
export function displayCommand(value: string) {
  let text = value.trim();
  for (const prefix of ['/bin/zsh -lc ', '/bin/bash -lc ', 'bash -lc ', 'zsh -lc ', '/bin/sh -c ', 'sh -c ']) if (text.startsWith(prefix)) {
    text = text.slice(prefix.length).trim(); const q = text[0]; if ((q === '"' || q === "'") && text.endsWith(q)) text = text.slice(1, -1); break;
  }
  return text;
}
// Do not stringify megabytes of encoded pixels into the tool log.
export function activityResult(item: Item) {
  const media = viewedImage(item);
  const raw: unknown = item.output;
  const text = typeof raw === 'string' ? raw : Array.isArray(raw) && media?.images.length
    ? raw.map(part => typeof part === 'string' ? part : part?.text).filter(Boolean).join('\n')
    : raw != null ? JSON.stringify(raw, null, 2) : item.error ? String(item.error) : '';
  return { text, media };
}

export function activityDetail(item: Item) {
  if (item.type === 'reasoning') return '';
  const kind = activityKind(item), summary = toolSummary(item);
  return kind === 'command' ? displayCommand(summary) : summary;
}
// User prompts can carry wrapped attachments and client context; show them as chips, not raw tags.
function messageBody(text: string) {
  const media = splitMedia(text);
  return { ...media, text: media.text.replace(/<(system-reminder|agent_connect_dispatch_context|agent_connect_handoff)>[\s\S]*?<\/\1>/g, '') };
}

export function userBubble(text = '') {
  const media = messageBody(text), replies = answeredQuestions(media.text);
  return {
    names: media.names,
    questions: replies.map(q => q.question),
    text: replies.length ? replies.map((q, i) => replies.length > 1 ? (i + 1) + '. ' + q.answer : q.answer).join('\n') : visibleReplies(media.text),
  };
}

export function userMessage(text = '') {
  const media = messageBody(text);
  return { names: media.names, text: visibleReplies(media.text) };
}

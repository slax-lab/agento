import { currentThreads, codexName, codexPlaceholder, inspectCodexThread, listedCodexThread } from './codex-index';
import { newCheckout, removeCheckout } from './codex-worktree';
import { codexAccess, codexPermission, codexPermissions } from './codex-permissions';
import { CodexDetails } from './codex-detail';
import { DecodeClock } from './decode-clock';
import { codexNative, type NativeRequest } from './session-native';
import { projectPath, projectFolders, confirmRoots, matchWorkspace, namedWorkspace, workspaceName, type NamedWorkspace } from './project-folders';
import { replayCodexEvents } from './codex-history';
import { remoteTool } from './remote-tools';
import { readAccountQuota, codexQuotaAccount, codexQuota } from './quota';
import { codexConsumerUsageURL, consumerUsageRequest, parseConsumerUsage } from './codex-account-usage';
import { codexUsageQuery, codexUsageSplit, codexUsageError, parseCodexUsage, CodexUsageDetails, type CodexUsageRow } from './codex-usage';
import { checkedArtifact } from './artifacts';
import { embeddedImages, mediaSuffix, stageCodexFiles } from './media';
import { CodexRemoteStream, base64, type CodexSocketIO, type Enrollment, type KeyIdentity } from './codex-stream';
import { classifyFailure, HostGates, RateLimitError, retryAfterMs } from './request-governor';
import { tokenClaims as claims, tokenIdentity as identityOf, enrollmentAccountMatches, validateStepUp, challengeExpiration, sameCodexAccount } from './codex-auth';
import type { Runtime, Device, Session, Frame, Item, Turn } from './kimi';
import { shrinking, tooLarge, type AppStream } from './stdio';
import { CodexHistoryReader, CodexSubscriptions, codexWriterConflict } from './codex-subscriptions';
import { dispatchInstructions, textAttachments, type AgentCapabilities, type SendOptions, type CreateOptions, type DeviceOptions, type SessionAction, type MCPServer, type ReviewTarget, type ModelOption } from './agent';
export { codexPermission, codexFullAccess } from './codex-permissions';
export type CodexCredentials = { source?: 'desktop'; accessToken: string; refreshToken: string; expiresAt: number; key?: KeyIdentity; clientId?: string; accountUserId?: string; enrollment?: Enrollment; pairedEnvironmentIds?: string[]; offlineEnvironmentIds?: string[]; pendingEnrollment?: { key: KeyIdentity; start: any; stepUpToken: string } };
export type CodexIO = CodexSocketIO & {
  // Only when the paired environment is this computer, with matching native path and turn.
  hostActivity?: { matches(name:string):boolean; read(home:string,thread:any):Promise<{turn:string;offset:number}|undefined> };
  readDesktopLogin?(): Promise<CodexCredentials>; request: Runtime['request']; load(): Promise<CodexCredentials | null>; save(value: CodexCredentials | null): Promise<void>;
  createKey(): Promise<KeyIdentity>; getKey(id: string): Promise<KeyIdentity>; deleteKey(id: string): Promise<void>;
  trace?(event: string, data: Record<string, string | number | boolean>): void; authorize(url: string, state: string): Promise<string>; randomSecret(): string;
};
const AUTH = 'https://auth.openai.com';
const BASE = 'https://chatgpt.com/backend-api/wham/remote/control';
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const unloadedThread = (error: any, id: string) => error?.code === -32600 &&
  (error.message === 'thread not found: ' + id || error.message === 'thread not loaded: ' + id);
export const codexActiveWriter = /thread \S+ already has an active writer/i;
export const codexActiveWriterStatus = '这个对话正在另一个 Codex 窗口中打开，这里只能查看';
function pendingFlag(status:any) {
  return status?.activeFlags?.includes('waitingOnUserInput') ? 'question' : status?.activeFlags?.includes('waitingOnApproval') ? 'approval' : undefined;
}
export function codexSession(thread: any): Session {
  // thread/list recency survives missed device notifications. updatedAt also
  // advances on replies and metadata writes and is used for reconciliation.
  const recency = unixTime(thread.recencyAt);
  return { id: thread.id, title: codexName(thread) || thread.preview?.slice(0, 90) || codexPlaceholder, last_prompt: thread.preview, cwd: typeof thread.cwd === 'string' ? thread.cwd : thread.cwd?.path, updated_at: iso(thread.updatedAt || thread.createdAt || Date.now() / 1000), ...(recency && { user_message_at: recency }), ...(pendingFlag(thread.status) && { pending_interaction:pendingFlag(thread.status) }), activity: thread.status?.type === 'active' ? 'turn' : 'idle' };
}
// Legacy approvals (execCommandApproval, applyPatchApproval) name the thread `conversationId`.
const threadOf = (p: any): string | undefined => p?.threadId ?? p?.conversationId;
const changesText = (changes: any) => (Array.isArray(changes) ? changes : []).map((c: any) => `${c.path}\n${c.diff || ''}`).join('\n');
export function codexItem(item: any): Item {
  const base = { item_id: item.id, status: item.status === 'inProgress' ? 'running' : 'ended', provider: 'codex', ...(typeof item.durationMs === 'number' ? { duration_ms: item.durationMs } : {}) };
  if (item.type === 'userMessage') {
    const images = embeddedImages(item);
    const text = (item.content || []).filter((c: any) => !(images.length && c.type === 'image')).map((c: any) =>
      c.text || (/image/i.test(c.type) ? '[图片]' : /audio/i.test(c.type) ? '[音频]' : c.name || '')).join('\n');
    return { ...base, type: 'user_message', text, ...(images.length && { images }),
      ...(typeof item.clientId === 'string' && item.clientId && item.clientId.length <= 256 && { clientId: item.clientId }),
      ...(item.startedAtMs > 0 && Number.isSafeInteger(item.startedAtMs) && { created_at: item.startedAtMs }) };
  }
  if (item.type === 'agentMessage' && item.questions?.length) {
    return { ...base, type: 'assistant_message', text: item.text || '', phase: item.phase, delivery: item.delivery, questions: item.questions };
  }
  if (item.type === 'agentMessage' || item.type === 'plan') return { ...base, type: item.type === 'plan' ? 'plan' : 'assistant_message', text: item.text || '', ...(item.phase ? { phase: item.phase } : {}) };
  if (item.type === 'reasoning') return { ...base, type: 'reasoning', text: [...(item.summary || []), ...(item.content || [])].join('\n') };
  if (item.type === 'commandExecution') return { ...base, type: 'tool_call', name: '终端', ...(item.processId && { process_id: item.processId }), input_text: item.command, output: item.aggregatedOutput || '' };
  if (item.type === 'fileChange') return { ...base, type: 'file_change', name: '文件修改', outcome:item.status, changes: item.changes, input_text: changesText(item.changes) };
  if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') {
    const names: Record<string,string> = { spawnAgent: '启动', sendInput: '追加指令', resumeAgent: '恢复', wait: '等待', closeAgent: '关闭',
      sendMessage: '发送消息', followupTask: '继续任务', interruptAgent: '中断', listAgents: '列出', started:'已启动', interacted:'交互', interrupted:'已中断', completed:'已完成' };
    const action = item.tool || item.kind;
    const ids = [...new Set<string>([...(item.receiverThreadIds || []), ...Object.keys(item.agentsStates || {}), item.agentThreadId].filter(Boolean))];
    const agent_refs = ids.filter(id => id !== item.senderThreadId).map(agent_id => ({
      agent_id, path: item.agentPath, model: item.model, effort: item.reasoningEffort, action,
      status: item.agentsStates?.[agent_id]?.status || (item.kind === 'started' ? 'running' : item.kind !== 'interacted' ? item.kind : undefined),
      message: item.agentsStates?.[agent_id]?.message,
    }));
    return { ...base, type: 'subagent', name: '子 Agent · ' + (names[action] || action || '协作'), agent_refs,
      sender: item.senderThreadId, input_text: item.prompt || item.agentPath || '',
      output: agent_refs.map(r => [r.path || r.agent_id, r.status, r.message].filter(Boolean).join(' · ')).join('\n') };
  }
  if (item.type === 'functionCallOutput') {
    const parts = Array.isArray(item.output) ? item.output : [];
    const images = embeddedImages({ content: parts });
    return { ...base, type:'tool_call', name:[item.namespace,item.name].filter(Boolean).join(' · '),
      ...(images.length && { images }), output: typeof item.output === 'string' ? item.output
        : parts.map((v:any)=>v.text || (images.length ? '' : '[附件]')).filter(Boolean).join('\n') };
  }
  if (item.type === 'enteredReviewMode' || item.type === 'exitedReviewMode') return { ...base, type:'system', name:item.type==='enteredReviewMode'?'开始审查':'审查结束', output:item.review };
  if (item.type === 'webSearch') return { ...base, type:'tool_call', name:'网页搜索', input_text:item.query || '', output: item.action ? JSON.stringify(item.action) : '' };
  if (item.type === 'contextCompaction') return { ...base, type:'system', name:base.status === 'running' ? '正在压缩上下文' : '上下文已压缩', input_text:'', compaction:true };
  if (item.type === 'imageView') {
    const images = embeddedImages(item);
    return { ...base, type:'tool_call', name:'查看图片', input_text:item.path, ...(images.length && { images }),
      ...(item.status === 'failed' && { status:'failed', output:item.error?.message }) };
  }
  if (item.type === 'imageGeneration') return { ...base, type:'tool_call', name:'生成图片', input_text:item.revisedPrompt, output:item.savedPath || '' };
  if (item.type === 'sleep') return { ...base, type:'tool_call', name:'等待', input_text: item.durationMs / 1000 + ' 秒' };
  if (item.type === 'dynamicToolCall' || item.type === 'mcpToolCall') {
    const parts = item.contentItems || item.result?.content || [];
    const images = embeddedImages({ content: parts });
    return { ...base, type:'tool_call', ...(images.length && { images }), name:[item.server || item.namespace, item.tool].filter(Boolean).join(' · '),
      input_text:JSON.stringify(item.arguments ?? {}), status: item.error || item.success === false || item.status === 'failed' ? 'failed' : base.status,
      output: item.error?.message || parts.map((v:any) => v.text || (/image/i.test(v.type) ? '[图片]' : '')).join('\n') ||
        (typeof item.result === 'string' ? item.result : item.result?.structuredContent ? JSON.stringify(item.result.structuredContent) : '') };
  }
  return { ...base, type: 'tool_call', name: item.tool || item.name || item.type, input_text: JSON.stringify(item.arguments ?? item.input ?? {}), output: typeof item.result === 'string' ? item.result : item.result ? JSON.stringify(item.result) : '' };
}
/** `model/list` rows with the reasoning levels each model advertises; hidden models stay out. */
export function codexModels(rows: any[]): ModelOption[] {
  return (Array.isArray(rows) ? rows : []).filter(m => m && !m.hidden && (m.model || m.id)).map(m => {
    const efforts: string[] = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e: any) => typeof e === 'string' ? e : e?.reasoningEffort).filter((e: unknown): e is string => typeof e === 'string' && !!e);
    if (!efforts.length && typeof m.defaultReasoningEffort === 'string' && m.defaultReasoningEffort) efforts.push(m.defaultReasoningEffort);
    return { id: m.model || m.id, ...(m.isDefault === true && { isDefault: true }), name: m.displayName || m.model || m.id, ...(efforts.length ? { efforts, ...(efforts.includes(m.defaultReasoningEffort) ? { defaultEffort: m.defaultReasoningEffort } : {}) } : {}), thinking: efforts.length ? 'always' as const : 'none' as const };
  });
}
const unixTime = (value: unknown) => typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : undefined;
export function codexTurn(turn: any, index: number): Turn {
  const started = unixTime(turn.startedAt), ended = unixTime(turn.completedAt);
  const failure = typeof turn.error?.message === 'string' && turn.error.message ? [codexNotice('error:' + turn.id, '错误', turn.error.message, typeof turn.error.additionalDetails === 'string' ? turn.error.additionalDetails : '')] : [];
  return { turn_id: turn.id, ordinal: index, status: turn.status === 'inProgress' ? 'running' : 'ended', outcome: turn.status, error: turn.error, items_complete: !['summary', 'notLoaded'].includes(turn.itemsView), ...(started ? { started_at: started } : {}), ...(ended ? { ended_at: ended } : {}), ...(typeof turn.durationMs === 'number' ? { duration_ms: turn.durationMs } : {}), items: [...(turn.items || []).map(codexItem), ...failure] };
}
/** A timeline entry for errors and warnings Codex reports outside of thread items. */
export const codexNotice = (id: string, name: string, text: string, detail = ''): Item => ({ item_id: id, type: 'tool_call', status: 'ended', provider: 'codex', name, input_text: text, output: detail });
/** Server requests a person answers through an interaction card. */
export const codexInteractive = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'execCommandApproval', 'applyPatchApproval']);
const accessText: Record<string, string> = { read: '读取', write: '写入', deny: '禁止访问' };
function permissionPath(path: any): string {
  if (typeof path === 'string') return path;
  if (path?.type === 'path') return String(path.path);
  if (path?.type === 'glob_pattern') return String(path.pattern);
  const v = path?.type === 'special' ? path.value || {} : {}, sub = v.subpath ? ` / ${v.subpath}` : '';
  const named: Record<string, string> = { root: '整个文件系统', minimal: '系统必需路径', project_roots: '项目目录' + sub, tmpdir: '临时目录', slash_tmp: '/tmp' };
  return named[v.kind] ?? (typeof v.path === 'string' ? v.path + sub : '未知路径');
}
/** Readable lines for a Codex permission profile: file system entries, legacy read/write lists and network access. */
export function codexPermissionLines(profile: any): string[] {
  const fs = profile?.fileSystem, lines: string[] = [];
  for (const e of Array.isArray(fs?.entries) ? fs.entries : []) lines.push(`${accessText[e?.access] || '访问'}：${permissionPath(e?.path)}`);
  for (const path of Array.isArray(fs?.read) ? fs.read : []) lines.push(`读取：${path}`);
  for (const path of Array.isArray(fs?.write) ? fs.write : []) lines.push(`写入：${path}`);
  if (profile?.network?.enabled === true) lines.push('访问网络');
  return lines;
}
// The persistent decision behind "允许并记住": an execpolicy prefix rule, else an allow rule for the requested host.
function rememberDecision(p: any): any {
  if (p?.kind === 'humanCommand') return undefined;
  const offered: any[] | undefined = Array.isArray(p?.availableDecisions) ? p.availableDecisions : undefined;
  const prefix = Array.isArray(p?.proposedExecpolicyAmendment) && p.proposedExecpolicyAmendment.length ? p.proposedExecpolicyAmendment : undefined;
  const execpolicy = offered ? offered.find(d => d?.acceptWithExecpolicyAmendment?.execpolicy_amendment?.length) : prefix && { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } };
  if (execpolicy) return execpolicy;
  const host = (Array.isArray(p?.proposedNetworkPolicyAmendments) ? p.proposedNetworkPolicyAmendments : []).find((a: any) => a?.action === 'allow' && a.host);
  return offered ? offered.find(d => d?.applyNetworkPolicyAmendment?.network_policy_amendment?.action === 'allow') : host && { applyNetworkPolicyAmendment: { network_policy_amendment: host } };
}
const sessionAllowed = (method: string, p: any) => method === 'mcpServer/elicitation/request' ? false
  : method === 'item/commandExecution/requestApproval' ? p?.kind !== 'humanCommand' && (!Array.isArray(p?.availableDecisions) || p.availableDecisions.includes('acceptForSession')) : true;
// URL elicitations and forms without fields can be accepted here; forms with fields need the desktop app.
function elicitationAccept(p: any): { action: 'accept'; content?: Record<string, never> } | undefined {
  if (p?.mode === 'url') return /^https?:\/\//i.test(p.url || '') ? { action: 'accept' } : undefined;
  if (['form', 'openai/form', 'openaiForm'].includes(p?.mode) && p.requestedSchema && typeof p.requestedSchema === 'object' && !Object.keys(p.requestedSchema.properties || {}).length) return { action: 'accept', content: {} };
  return undefined;
}
/** Maps a Codex server request to the generic interaction the apps render. Approval cards read the optional
 *  `title`, `session_scope`, `can_approve`, `approve_label`, `remember_label`, `link` and `permissions_text`. */
export function codexInteraction(method: string, p: any): { kind: 'approval' | 'question'; request: Record<string, unknown> } {
  if (method === 'item/tool/requestUserInput') return { kind: 'question', request: { questions: (p.questions || []).map((q: any) => ({ ...q, allow_other: true, options: (q.options || []).map((o: any) => ({ ...o, id: o.label })) })) } };
  if (method === 'item/permissions/requestApproval') {
    const lines = codexPermissionLines(p.permissions);
    return { kind: 'approval', request: { tool_name: '权限', title: '授予额外权限？', action: p.reason || 'Codex 请求扩大沙箱权限', tool_input_display: lines.join('\n') || '（未列出具体范围）', permissions_text: lines, session_scope: true } };
  }
  if (method === 'mcpServer/elicitation/request') {
    const schema = p.requestedSchema && typeof p.requestedSchema === 'object' ? p.requestedSchema : {}, required: string[] = Array.isArray(schema.required) ? schema.required : [];
    const fields = Object.entries(schema.properties || {}).map(([key, field]: [string, any]) => `${field?.title || key}${required.includes(key) ? '（必填）' : ''}${field?.description ? '：' + field.description : ''}`);
    const accept = elicitationAccept(p), link = accept && p.mode === 'url' ? String(p.url) : undefined;
    return { kind: 'approval', request: { tool_name: 'MCP · ' + (p.serverName || '服务'), title: link ? '在浏览器中完成 MCP 请求？' : 'MCP 服务请求信息', action: p.message || 'MCP 服务请求你的输入',
      tool_input_display: link || (fields.length ? '需要填写：\n' + fields.join('\n') + '\n\n这类表单请在 Codex 桌面端填写，也可以拒绝让任务继续。' : p.mode === 'openai/userVerification' ? '需要在 Codex 桌面端完成设备验证，也可以拒绝让任务继续。' : undefined),
      session_scope: false, can_approve: !!accept, approve_label: link ? '已完成' : '确认', ...(link ? { link } : {}) } };
  }
  const file = method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval';
  const command = Array.isArray(p.command) ? p.command.join(' ') : p.command, network = p.networkApprovalContext?.host ? `访问网络：${p.networkApprovalContext.host}（${p.networkApprovalContext.protocol}）` : undefined;
  const remember = method === 'item/commandExecution/requestApproval' ? rememberDecision(p) : undefined, extra = codexPermissionLines(p.additionalPermissions);
  const rule = remember?.acceptWithExecpolicyAmendment?.execpolicy_amendment, host = remember?.applyNetworkPolicyAmendment?.network_policy_amendment?.host;
  return { kind: 'approval', request: { tool_name: file ? '文件修改' : '终端命令', action: p.reason || network || command || 'Codex 请求执行操作', tool_input_display: command || p.changes || p.fileChanges, session_scope: sessionAllowed(method, p),
    ...(remember ? { remember_label: rule ? '允许并记住此类命令' : `始终允许 ${host}`, remember_detail: rule ? rule.join(' ') : host } : {}), ...(extra.length ? { permissions_text: extra } : {}) } };
}
/** Result for a server request no person answers. Only sent on connections this app owns exclusively. */
export function codexAutomaticReply(method: string, params: any): { result: unknown } | { error: string } {
  if (method === 'currentTime/read') return { result: { currentTimeAt: Math.floor(Date.now() / 1000) } };
  if (method === 'item/tool/call') return { result: { success: false, contentItems: [{ type: 'inputText', text: `Agent Connect 没有注册动态工具 ${params?.tool || ''}`.trim() }] } };
  if (method === 'account/chatgptAuthTokens/refresh') return { error: 'Agent Connect 不托管这台主机的 ChatGPT 登录令牌' };
  if (method === 'attestation/generate') return { error: 'Agent Connect 不提供客户端证明' };
  return { error: `Agent Connect 不支持 ${method}` };
}
// A fresh thread can become writable before model/list settles. The native
// image input and session file transport do not depend on model discovery.
export const codexAttachments = { images: true, files: true, binaryFiles: true } as const;

export class CodexClient {
  readonly attachmentCapabilities = codexAttachments;
  private credentials: CodexCredentials | null = null;
  private refresh?: Promise<void>; private remoteRefresh?: Promise<Enrollment>; private enrollmentTask?: Promise<void>;
  private connections = new Map<string, Promise<AppStream>>();
  private liveStreams = new Set<AppStream>();
  private connectionGeneration = 0;
  private freshThreads = new Map<string, AppStream>();
  // Cursors belong to an anchor turn. Different consumers can page the same
  // thread independently, including a new DSH view after its last lease expired.
  private historyPages = new Map<string, Map<number, string>>();
  private rememberPage(key: string, ordinal: number, cursor?: string) {
    if (!cursor) return;
    let pages = this.historyPages.get(key);
    if (!pages) this.historyPages.set(key, pages = new Map());
    pages.set(ordinal, cursor);
    if (this.historyPages.size > 256) this.historyPages.delete(this.historyPages.keys().next().value!);
  }
  private threadModels = new Map<string, string>();
  /** Settings `thread/start` reported, shown until the thread has a rollout to resume. */
  /** Open watchers by thread, so overrides that took effect with `turn/start` show up (Codex sends no notification for them). */
  private settingsWatchers = new Map<string, (settings: { model?: string; effort?: string; permission?: string; plan_mode?: boolean }) => void>();
  private startedSettings = new Map<string, { model?: string; effort?: string; permission?: string }>();
  private activeTurns = new Map<string, string>();
  private subscriptions?: Map<string, CodexSubscriptions>;
  private readers = new Map<string, Set<CodexHistoryReader>>();
  private rollouts = new WeakMap<AppStream,Map<string,any>>();
  private sameHost = new Set<string>();
  // A local reader and the signed-in desktop may have different app-server
  // processes. Only the process already running this exact turn may steer it.
  pairedWriter?: (home: string, path: string, id: string, turn: string) => Promise<AppStream | undefined>;
  async runningWriter(device: string, home: string, path: string, id: string, turn: string) {
    if (!this.sameHost.has(device) || this.deviceAccess.get(device) !== 'paired') return;
    const stream = await this.stream(device);
    if (stream.codexHome !== home) return;
    const { thread } = await stream.rpc('thread/read', { threadId: id, includeTurns: false }, 5000);
    if (thread?.id !== id || thread.path !== path || thread.status?.type !== 'active') return;
    const { data } = await stream.rpc('thread/turns/list', {
      threadId: id, limit: 1, sortDirection: 'desc', itemsView: 'full',
    }, 5000);
    if (data?.[0]?.id !== turn || data[0].status !== 'inProgress' || stream.isClosed ||
        !this.sameHost.has(device) || this.deviceAccess.get(device) !== 'paired') return;
    return stream;
  }
  // A desktop can join after the host UI opened this thread. Its lifetime
  // is independent of the shared watch and of an occasional local writer.
  private externalViews = new Map<string, number>();
  followExternal(device: string, session: string) {
    const key = this.threadKey(device, session);
    this.externalViews.set(key, (this.externalViews.get(key) ?? 0) + 1);
    for (const reader of this.readers.get(key) ?? []) reader.idle();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const n = (this.externalViews.get(key) ?? 1) - 1;
      if (n) this.externalViews.set(key, n);
      else this.externalViews.delete(key);
    };
  }
  private refreshReaders(key:string,stamp:number,active:boolean) {
    for (const reader of this.readers.get(key) || []) reader.refresh(stamp,active);
  }
  private activityFor(device:string) {
    return this.local?.activity ?? (this.sameHost.has(device) ? this.io.hostActivity : undefined);
  }
  private modelLists = new WeakMap<AppStream, { until: number; value: Promise<ModelOption[]> }>();
  useOnDemandThreads() { this.subscriptions ??= new Map(); }
  async releaseIdleThreads() {
    if (this.subscriptions) await Promise.all([...this.subscriptions.values()].map(s => s.releaseIdle()));
  }
  // A copied rollout can use the same thread ID on different paired hosts.
  private threadKey(device: string, id: string) {
    return this.subscriptions ? JSON.stringify([device, id]) : id;
  }
  private subscriptionsFor(device: string) {
    if (!this.subscriptions) return;
    let subscriptions = this.subscriptions.get(device);
    if (!subscriptions) {
      subscriptions = new CodexSubscriptions(id => {
        const key = this.threadKey(device, id);
        this.freshThreads.delete(key);
        this.startedSettings.delete(key);
        for (const reader of this.readers.get(key) ?? []) reader.idle();
      });
      this.subscriptions.set(device, subscriptions);
    }
    return subscriptions;
  }
  holdsThread(id: string, device = 'localhost') { return !!this.subscriptions?.get(device)?.has(id); }
  private approvalKey(device: string, session: string | undefined, id: string) {
    return this.subscriptions ? JSON.stringify([device, session, id]) : id;
  }
  private approvals = new Map<string, { device: string; stream: AppStream; id: string | number; method: string; params: any }>();
  private generation = 0;
  private deviceAccess = new Map<string, Device['pairing']>();
  private usageDetails = new CodexUsageDetails();
  private gates = new HostGates();
  // Explicit user actions (refresh, retry, reconnect, pair, login) re-arm hosts.
  resetConnections(device?: string) { this.gates.reset(device); }
  // App activation/wake: shorten long retryable waits so hosts recover promptly.
  nudgeConnections() { this.gates.nudge(); }
  private consumerUsageCache = new Map<string, { until: number; result: ReturnType<typeof parseConsumerUsage> }>();
  constructor(private io: CodexIO, private local?: {
    activity?: { read(home:string, thread:any):Promise<{turn:string; offset:number} | undefined> };
    available(): Promise<boolean>; connect(): Promise<AppStream> }) {}
  // Re-authenticating the same ChatGPT account keeps this client's device key,
  // enrollment and per-host pairings; switching accounts starts clean.
  matchesLogin(next: CodexCredentials) {
    return !!this.credentials && sameCodexAccount(this.credentials.accessToken, next.accessToken);
  }
  get accountEmail(): string | undefined {
    if (!this.credentials) return;
    try {
      const profile = claims(this.credentials.accessToken);
      const email = profile['https://api.openai.com/profile']?.email ?? profile.email;
      if (typeof email === 'string' && email.includes('@') && email.length < 256) return email;
    } catch { /* Older credentials may not have a profile. */ }
  }
  async replaceLogin(next: CodexCredentials) {
    const previous = this.credentials ?? await this.io.load().catch(() => null);
    const same = !!previous && sameCodexAccount(previous.accessToken, next.accessToken);
    if (!same) await this.logout(); else { this.generation++; this.suspend(); }
    const { key, clientId, accountUserId, enrollment, pairedEnvironmentIds, offlineEnvironmentIds } = same ? previous! : {} as Partial<CodexCredentials>;
    this.credentials = { ...next, ...(same ? { key, clientId, accountUserId, enrollment, pairedEnvironmentIds, offlineEnvironmentIds } : {}) };
    if (same) { this.deviceAccess.clear(); for (const id of pairedEnvironmentIds || []) this.deviceAccess.set(id, 'paired'); }
    await this.io.save(this.credentials);
  }
  async useDesktopLogin() { if (!this.io.readDesktopLogin) throw new Error('请使用设备授权登录'); await this.replaceLogin(await this.io.readDesktopLogin()); }
  async restore() {
    if (this.local) return this.local.available();
    this.credentials = await this.io.load(); this.deviceAccess.clear();
    for (const id of this.credentials?.pairedEnvironmentIds || []) this.deviceAccess.set(id, 'paired');
    return !!this.credentials;
  }
  suspend() { this.subscriptions?.forEach(s => s.reset()); this.subscriptions?.clear(); this.unsupported.clear(); this.activeTurns.clear(); this.connectionGeneration++; this.readStates.clear(); this.replacedReadRevisions.clear(); this.deferredRead.clear(); for (const stream of this.liveStreams) stream.close(); this.liveStreams.clear(); this.connections.clear(); this.freshThreads.clear(); }
  wake() { for (const stream of this.liveStreams) if (stream instanceof CodexRemoteStream) stream.wake(); }
  async logout() { this.generation++; this.suspend(); this.approvals.clear(); this.deviceAccess.clear(); this.usageDetails.clear(); this.consumerUsageCache.clear(); this.credentials = null; await this.io.save(null); }
  private async json(url: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await this.io.request(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    this.io.trace?.('http', { path: new URL(url).pathname, status: response.status });
    if (response.status === 429) throw new RateLimitError('Codex 请求过于频繁，请稍后再试', retryAfterMs(response.retryAfter));
    let data: any; try { data = JSON.parse(response.text); } catch { throw new Error(`Codex 服务响应异常（${response.status}）`); }
    return { status: response.status, data };
  }
  async beginLogin() {
    const { status, data } = await this.json(AUTH + '/api/accounts/deviceauth/usercode', { client_id: CLIENT_ID });
    if (status !== 200 || !data.device_auth_id) throw new Error('无法开始 Codex 登录，请确认账号允许设备授权');
    return { ...data, user_code: data.user_code || data.usercode, verification_uri: AUTH + '/codex/device', verification_uri_complete: AUTH + '/codex/device', deadline: Date.now() + 900000, interval: Number(data.interval) || 5 };
  }
  async pollLogin(flow: any, accept = (next: CodexCredentials) => this.replaceLogin(next)): Promise<'pending' | 'success'> {
    if (Date.now() > flow.deadline) throw new Error('Codex 授权码已过期');
    const generation = this.generation;
    const { status, data } = await this.json(AUTH + '/api/accounts/deviceauth/token', { device_auth_id: flow.device_auth_id, user_code: flow.user_code });
    if ([403, 404].includes(status)) return 'pending';
    if (status !== 200) throw new Error('Codex 设备授权失败');
    const token = await this.json(AUTH + '/oauth/token', { grant_type: 'authorization_code', client_id: CLIENT_ID, code: data.authorization_code, code_verifier: data.code_verifier, redirect_uri: AUTH + '/deviceauth/callback' });
    if (generation !== this.generation) throw new Error('登录已取消');
    if (token.status !== 200) throw new Error('Codex 登录令牌交换失败');
    const tokens = token.data;
    if (!tokens.access_token || !tokens.refresh_token) throw new Error('Codex 登录响应缺少凭据');
    await accept({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: claims(tokens.access_token).exp * 1000 });
    return 'success';
  }
  private async authHeaders(force = false): Promise<Record<string, string>> {
    if (!this.credentials) throw new Error('请先登录 Codex');
    if (force || this.credentials.expiresAt < Date.now() + 60000) {
      if (!this.refresh) this.refresh = (async () => {
        const generation = this.generation, previous = this.credentials!;
        if (previous.source === 'desktop') {
          const latest = await this.io.readDesktopLogin?.();
          if (!latest || latest.expiresAt < Date.now() + 30000 || !sameCodexAccount(latest.accessToken, previous.accessToken)) throw new Error('请先在 Codex 桌面端重新登录');
          if (generation !== this.generation) throw new Error('登录状态已改变');
          this.credentials = { ...previous, ...latest }; await this.io.save(this.credentials); return;
        }
        const { status, data } = await this.json(AUTH + '/oauth/token', { grant_type: 'refresh_token', refresh_token: previous.refreshToken, client_id: CLIENT_ID });
        if (generation !== this.generation) throw new Error('登录状态已改变');
        if (status !== 200) throw new Error('Codex 登录已过期，请重新登录');
        this.credentials = { ...previous, accessToken: data.access_token, refreshToken: data.refresh_token || previous.refreshToken, expiresAt: claims(data.access_token).exp * 1000 };
        await this.io.save(this.credentials);
      })().finally(() => { this.refresh = undefined; });
      await this.refresh;
    }
    const id = identityOf(this.credentials!.accessToken);
    return { Authorization: `Bearer ${this.credentials!.accessToken}`, 'ChatGPT-Account-Id': id.chatgpt_account_id || id.account_id, originator: 'agent_connect' };
  }
  private async backend(tail: string, body?: unknown) {
    let result = await this.json(BASE + tail, body, await this.authHeaders());
    if (result.status === 401) result = await this.json(BASE + tail, body, await this.authHeaders(true));
    if (result.status < 200 || result.status >= 300) throw Object.assign(new Error(result.data.detail || result.data.error?.message || `Codex 请求失败（${result.status}）`), { status:result.status });
    return result.data;
  }
  // Missing environments may still have a transcript on disk. Keep these IDs
  // separate from deviceAccess, which is used to authorize live connections.
  canReadOffline(env: string) {
    const login = this.credentials;
    return !!login?.clientId && !!(login.pairedEnvironmentIds?.includes(env) || login.offlineEnvironmentIds?.includes(env));
  }
  async devices(): Promise<{ devices: Device[] }> {
    if (this.local) return { devices: [{ device_id: 'localhost', alias: '本机 · Codex', status: await this.local.available() ? 'online' : 'offline', pairing: 'paired' }] };
    const generation = this.generation;
    let cursor: string | undefined, items: any[] = [];
    do { const page = await this.backend('/environments?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')); items.push(...page.items); cursor = page.cursor; } while (cursor && items.length < 1000);
    const clientId = this.credentials?.clientId;
    const devices: Device[] = items.map(e => ({ device_id: e.env_id, alias: e.display_name || e.host_name || e.name || 'Codex 主机',
      ...(typeof e.host_name === 'string' && e.host_name && { host_name: e.host_name }), status: e.online ? 'online' : 'offline', platform: e.os, pairing: 'unpaired' }));
    // Account discovery and controller enrollment do not grant access to a host.
    // Read each host's paired clients, matching this application's own client ID.
    let at = 0;
    if (clientId) await Promise.all(Array.from({ length: Math.min(3, devices.length) }, async () => {
      while (at < devices.length) {
        const device = devices[at++];
        try {
          let cursor: string | undefined, pages = 0;
          do {
            const page = await this.backend('/environments/' + encodeURIComponent(device.device_id) + '/clients?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
            if (!Array.isArray(page.items)) throw new Error('配对列表响应异常');
            if (page.items.some((c: any) => c.client_id === clientId && (!c.enrollment_status || c.enrollment_status === 'enrolled_device_key'))) { device.pairing = 'paired'; break; }
            cursor = page.cursor;
            if (++pages >= 100 && cursor) throw new Error('配对列表未读取完整');
          } while (cursor);
        } catch (error) {
          device.pairing = 'unknown';
          device.checkFailed = classifyFailure(error).kind !== 'fatal';
          device.pairingError = device.checkFailed ? '暂时无法核验配对，恢复连接后自动重试' : '请重新验证设备授权';
        }
      }
    }));
    if (generation !== this.generation || clientId !== this.credentials?.clientId) throw new Error('登录状态已改变');
    for (const device of devices) {
      const previous = this.deviceAccess.get(device.device_id);
      this.deviceAccess.set(device.device_id, device.pairing);
      if (device.pairing === 'paired' && (previous !== 'paired' || this.gates.check(device.device_id).fatal)) this.gates.reset(device.device_id);
      if (device.pairing !== 'paired' && !device.checkFailed) this.closeDevice(device.device_id);
    }
    this.sameHost = new Set(devices.filter(d=>d.pairing==='paired' && d.host_name &&
      this.io.hostActivity?.matches(d.host_name)).map(d=>d.device_id));
    const found = new Set(devices.map(d => d.device_id));
    for (const id of this.deviceAccess.keys()) if (!found.has(id)) { this.deviceAccess.delete(id); this.closeDevice(id); }
    if (this.credentials && clientId) {
      const known = new Set(this.credentials.pairedEnvironmentIds);
      const pairedEnvironmentIds = devices.filter(d => d.pairing === 'paired' || (d.checkFailed && known.has(d.device_id))).map(d => d.device_id).sort();
      const offline = new Set(this.credentials.offlineEnvironmentIds);
      for (const id of known) if (!found.has(id)) offline.add(id);
      for (const d of devices) if (!d.checkFailed) offline.delete(d.device_id);
      const offlineEnvironmentIds = [...offline].sort();
      if (JSON.stringify(pairedEnvironmentIds) !== JSON.stringify(this.credentials.pairedEnvironmentIds) ||
          JSON.stringify(offlineEnvironmentIds) !== JSON.stringify(this.credentials.offlineEnvironmentIds ?? [])) {
        this.credentials = { ...this.credentials, pairedEnvironmentIds, ...(offlineEnvironmentIds.length || this.credentials.offlineEnvironmentIds ? { offlineEnvironmentIds } : {}) };
        await this.io.save(this.credentials);
      }
    }
    return { devices };
  }
  get authorized() { return !!this.local || !!this.credentials?.clientId; }
  async authorizeDevice() {
    if (this.enrollmentTask) return this.enrollmentTask;
    this.enrollmentTask = this.enroll().finally(() => { this.enrollmentTask = undefined; });
    return this.enrollmentTask;
  }
  private async enrollmentProof(challenge: any, key: KeyIdentity, clientId: string, accountUserId: string, path: string) {
    if (challenge.account_user_id !== accountUserId || challenge.client_id !== clientId || challenge.target_origin !== 'https://chatgpt.com' || challenge.target_path !== '/backend-api/codex/remote/control' + path || challenge.purpose !== 'remote_control_client_enrollment' || challenge.audience !== 'remote_control_client_enrollment' || !/^[A-Za-z0-9_-]{43,}$/.test(challenge.nonce) || challengeExpiration(challenge.challenge_expires_at) <= Date.now()) throw new Error('Codex 注册挑战不匹配或已过期，请重试');
    const hash = await this.io.sha256(JSON.stringify({ algorithm: key.algorithm, keyId: key.keyId, protectionClass: key.protectionClass, publicKeySpkiDerBase64: key.publicKeySpkiDerBase64 }));
    if (challenge.device_identity_hash && challenge.device_identity_hash !== hash) throw new Error('Codex 设备身份不匹配');
    const payload = { accountUserId, audience: challenge.audience, challengeExpiresAt: challenge.challenge_expires_at, challengeId: challenge.challenge_id, clientId, deviceIdentitySha256Base64url: hash, nonce: challenge.nonce, targetOrigin: challenge.target_origin, targetPath: challenge.target_path, type: 'remoteControlClientEnrollment' };
    const encoded = base64(JSON.stringify({ domain: 'codex-device-key-sign-payload/v1', payload }));
    const signature = await this.io.sign(key.keyId, encoded);
    return { challenge_token: challenge.challenge_token, key_id: key.keyId, signature_der_base64: signature.signatureDerBase64, signed_payload_base64: encoded, algorithm: signature.algorithm };
  }
  private async saveEnrollment(result: Enrollment, key: KeyIdentity, previous = this.credentials) {
    if (!previous || result.client_id !== previous.clientId || result.account_user_id !== previous.accountUserId || Date.parse(result.expires_at) <= Date.now() || JSON.stringify(result.scopes) !== JSON.stringify(['remote_control_controller_websocket'])) throw new Error('Codex 注册响应不匹配');
    const saved = { ...previous, key, enrollment: result, pendingEnrollment: undefined }; await this.io.save(saved); this.credentials = saved;
  }
  private async enroll() {
    await this.authHeaders(); if (!this.credentials) throw new Error('请先登录 Codex');
    if (this.credentials.key && this.credentials.clientId) { await this.io.getKey(this.credentials.key.keyId); await this.sessionToken(true); return; }
    const generation = this.generation, identity = identityOf(this.credentials.accessToken);
    let pending = this.credentials.pendingEnrollment;
    if (pending) {
      try { validateStepUp(pending.stepUpToken, this.credentials.accessToken); await this.io.getKey(pending.key.keyId); }
      catch { await this.io.deleteKey(pending.key.keyId).catch(() => {}); pending = undefined; this.credentials = { ...this.credentials, pendingEnrollment: undefined }; await this.io.save(this.credentials); }
    }
    let phase = 'start';
    try {
      if (!pending) {
        const start = await this.backend('/client/enroll/start', {}), key = await this.io.createKey(); let retained = false;
        try {
          if (!enrollmentAccountMatches(start.account_user_id, identity)) throw new Error('Codex 注册账号不匹配');
          const verifier = this.io.randomSecret(), state = this.io.randomSecret(), redirect = 'http://localhost:1457/auth/callback';
          const query = new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirect, scope: 'codex.remote_control.enroll', code_challenge: await this.io.sha256(verifier), code_challenge_method: 'S256', state, originator: 'agent_connect', reauth: 'remote_control', max_age: '0', codex_cli_simplified_flow: 'true', allowed_workspace_id: identity.chatgpt_account_id, current_workspace_id: identity.chatgpt_account_id });
          phase = 'browser'; this.io.trace?.('enrollment', { phase });
          const callback = new URL(await this.io.authorize(AUTH + '/oauth/authorize?' + query, state));
          if (callback.searchParams.get('state') !== state || !callback.searchParams.get('code')) throw new Error('Codex 验证被取消或响应不匹配');
          phase = 'token';
          const token = await this.json(AUTH + '/oauth/token', { grant_type: 'authorization_code', code: callback.searchParams.get('code'), code_verifier: verifier, client_id: CLIENT_ID, redirect_uri: redirect });
          if (token.status !== 200) throw new Error(`Codex 二次验证失败（${token.status}）`);
          phase = 'identity'; validateStepUp(token.data.access_token, this.credentials.accessToken);
          if (generation !== this.generation) throw new Error('登录已退出');
          pending = { key, start, stepUpToken: token.data.access_token };
          // Kept only in encrypted credential storage. Lets a fresh authorization
          // survive a transient enrollment/proof failure without another login.
          this.credentials = { ...this.credentials, pendingEnrollment: pending }; await this.io.save(this.credentials); retained = true;
        } finally { if (!retained) await this.io.deleteKey(key.keyId); }
      }
      if (challengeExpiration(pending.start.device_key_challenge.challenge_expires_at) < Date.now() + 10000) {
        pending = { ...pending, start: await this.backend('/client/enroll/start', {}) };
        if (!enrollmentAccountMatches(pending.start.account_user_id, identity)) throw new Error('Codex 注册账号不匹配');
        this.credentials = { ...this.credentials, pendingEnrollment: pending }; await this.io.save(this.credentials);
      }
      const { key, start, stepUpToken } = pending;
      phase = 'proof'; this.io.trace?.('enrollment', { phase });
      const proof = await this.enrollmentProof(start.device_key_challenge, key, start.client_id, start.account_user_id, '/client/enroll/finish');
      if (generation !== this.generation) throw new Error('登录已退出');
      phase = 'finish';
      const result = await this.backend('/client/enroll/finish', { client_id: start.client_id, step_up_token: stepUpToken, device_identity: { key_id: key.keyId, public_key_spki_der_base64: key.publicKeySpkiDerBase64, algorithm: key.algorithm, protection_class: key.protectionClass }, device_key_proof: proof });
      phase = 'save';
      await this.saveEnrollment(result, key, { ...this.credentials, clientId: start.client_id, accountUserId: start.account_user_id });
      this.io.trace?.('enrollment', { phase: 'complete' });
    } catch (error) { this.io.trace?.('enrollment_failed', { phase, message: error instanceof Error ? error.message : 'Unknown failure' }); throw error; }
  }

  private async sessionToken(force = false) {
    const c = this.credentials;
    if (!c?.key || !c.clientId || !c.accountUserId) throw new Error('请先在连接管理中完成 Codex 设备验证与配对');
    if (!force && c.enrollment && Date.parse(c.enrollment.expires_at) > Date.now() + 30000) return c.enrollment;
    if (this.remoteRefresh) return this.remoteRefresh;
    this.remoteRefresh = this.refreshSession(c).finally(() => { this.remoteRefresh = undefined; });
    return this.remoteRefresh;
  }
  private async refreshSession(c: CodexCredentials) {
    const generation = this.generation;
    const start = await this.backend('/client/refresh/start', { client_id: c.clientId });
    const proof = await this.enrollmentProof(start.device_key_challenge, c.key!, c.clientId!, c.accountUserId!, '/client/refresh/finish');
    const result = await this.backend('/client/refresh/finish', { client_id: c.clientId, device_key_proof: proof });
    if (generation !== this.generation) throw new Error('登录状态已改变');
    await this.saveEnrollment(result, c.key!); return result as Enrollment;
  }
  async pair(code: string, expectedEnvironmentId?: string) {
    if (!this.credentials?.clientId) throw new Error('请先完成设备验证');
    const generation = this.generation, clientId = this.credentials.clientId;
    const text = code.trim(); let pairingCode: string | null = null;
    if (text.includes('://')) { const url = new URL(text); if (!['chatgpt.com', 'www.chatgpt.com'].includes(url.hostname) && url.protocol !== 'codex:') throw new Error('请使用 Codex 显示的配对链接'); pairingCode = url.searchParams.get('pairing_code') || url.searchParams.get('pairingCode'); if (!pairingCode) throw new Error('链接中没有配对码'); }
    if (!pairingCode && !/^[a-z0-9]{8}$/i.test(text.replace(/[-\s]/g, ''))) throw new Error('请输入 8 位配对码');
    const result = await this.backend('/client/pair', { client_id: clientId, ...(pairingCode ? { pairing_code: pairingCode } : { manual_pairing_code: text.replace(/[^a-z0-9]/gi, '').toUpperCase() }) });
    if (generation !== this.generation || clientId !== this.credentials?.clientId) throw new Error('登录状态已改变');
    if (typeof result.environment_id !== 'string' || !result.environment_id) throw new Error('配对响应缺少目标设备，尚未加入任何主机，请刷新核验');
    const device = result.environment_id;
    this.credentials = { ...this.credentials!, pairedEnvironmentIds: [...new Set([...(this.credentials?.pairedEnvironmentIds || []), device])].sort() };
    await this.io.save(this.credentials); this.deviceAccess.set(device, 'paired'); this.closeDevice(device);
    if (expectedEnvironmentId && device !== expectedEnvironmentId) throw new Error('该配对码属于另一台主机，已按服务端返回的实际设备更新。所选主机仍需使用它自己的配对码。');
    return result;
  }
  private closeDevice(device: string) { const connection = this.connections.get(device); this.connections.delete(device); void connection?.then(stream => { stream.close(); this.liveStreams.delete(stream); }).catch(() => {}); }
  onRemoteTool?: (device: string, thread: string, args: unknown, name?:string) => Promise<unknown>;
  onTitle?: (device: string, thread: string, title: string) => void;
  onReading?: (device: string, frame: Frame) => void;
  onUsage?: (device: string, frame: Frame) => void;
  private readonly announcedNames = new WeakMap<AppStream, Map<string, string>>();
  private observeUsage(device: string, stream: AppStream) {
    const generation = this.connectionGeneration;
    const names = new Map<string, string>();
    this.announcedNames.set(stream, names);
    const subscriptions = this.subscriptionsFor(device);
    if (subscriptions) stream.subscribeClose(() => subscriptions.disconnected(stream));
    stream.subscribe(message => {
      const p = message.params;
      if (generation === this.connectionGeneration && message.method === 'item/tool/call' &&
          message.id != null && ((!this.local && p?.tool === remoteTool.name) || p?.tool === 'toagent_task') && typeof p.threadId === 'string' && this.onRemoteTool) {
        const reply = (success: boolean, text: string) => {
          if (!stream.isClosed && generation === this.connectionGeneration)
            stream.respond(message.id, { success, contentItems: [{ type: 'inputText', text }] });
        };
        void this.onRemoteTool(device, p.threadId, p.arguments, p.tool)
          .then(result => reply(true, JSON.stringify(result)), error => reply(false, String(error))).catch(() => {});
      }
      if (generation === this.connectionGeneration && message.method === 'thread/name/updated' &&
          typeof p?.threadId === 'string' && typeof p.threadName === 'string' && p.threadName.trim()) {
        // The device may announce the title before its first row or while an
        // older page is in flight. Keep this bounded and scoped to one socket.
        names.delete(p.threadId);
        names.set(p.threadId, p.threadName.trim());
        if (names.size > 256) names.delete(names.keys().next().value!);
        this.onTitle?.(device, p.threadId, p.threadName.trim());
      }
      if (message.method === 'thread/deleted') {
        names.delete(p?.threadId);
        if (generation === this.connectionGeneration && p?.threadId) this.acceptReadState(device + ':' + p.threadId, undefined);
      }
      if (generation === this.connectionGeneration && message.method === 'thread/readState/changed' && p?.threadId && p.readState) {
        if (!this.acceptReadState(device + ':' + p.threadId, p.readState)) return;
        this.onReading?.(device, { type: 'read_state', session_id: p.threadId, unread: p.readState.firstUnread != null });
      }
      if (generation === this.connectionGeneration && message.method === 'turn/completed' && p?.threadId && p.turn?.id) {
        this.onReading?.(device, { type: 'turn.ended', session_id: p.threadId,
          turn: { turn_id: p.turn.id, status: p.turn.status, outcome: p.turn.status } });
      }
      if (subscriptions && p?.threadId) subscriptions.event(stream, message.method, p.threadId, p.status?.type);
      if (generation === this.connectionGeneration && message.method === 'thread/tokenUsage/updated' && typeof p?.threadId === 'string' && p.tokenUsage?.total) {
        this.onUsage?.(device, { type: 'usage', session_id: p.threadId, usage: p.tokenUsage });
      }
    });
  }
  // Only on the local app-server: it is spawned for this app alone, so no other client can be the intended responder.
  private replyAutomatically(stream: AppStream) {
    stream.subscribe(message => {
      if (message.id == null || typeof message.method !== 'string' || codexInteractive.has(message.method)) return;
      if(message.method==='item/tool/call' && message.params?.tool==='toagent_task' && this.onRemoteTool && typeof message.params.threadId==='string')return;
      const reply = codexAutomaticReply(message.method, message.params);
      this.io.trace?.('server_request', { method: message.method, handled: 'result' in reply });
      if ('result' in reply) stream.respond(message.id, reply.result);
      else (stream as AppStream & { reject?(id: string | number, message: string): void }).reject?.(message.id, reply.error);
    });
  }
  private async stream(device: string) {
    this.io.trace?.('connection', { device, phase: 'requested', cached: this.connections.has(device) });
    if (this.local) {
      if (!this.connections.has(device)) {
        const pending = this.local.connect().then(stream => { this.liveStreams.add(stream); this.observeUsage(device, stream); this.replyAutomatically(stream); stream.subscribeClose(() => { this.liveStreams.delete(stream); this.connections.delete(device); }); return stream; }).catch(error => { this.connections.delete(device); throw error; });
        this.connections.set(device, pending);
      }
      return this.connections.get(device)!;
    }
    if (this.deviceAccess.get(device) !== 'paired') throw new Error('这台 Codex 主机尚未完成配对，请在管理连接中单独接入');
    let promise = this.connections.get(device);
    if (!promise) {
      const generation = this.connectionGeneration;
      promise = (async () => {
        const enrollment = await this.sessionToken(), headers = await this.authHeaders();
        if (generation !== this.connectionGeneration) throw new Error('Codex 连接已取消');
        // A host may drop the first initialization during reconnect. Rebuild only
        // the transport handshake; never replay turn/start or other user writes.
        for (let attempt = 0; ; attempt++) {
          if (generation !== this.connectionGeneration) throw new Error('Codex 连接已取消');
          const stream = new CodexRemoteStream(this.io, device, this.credentials!.key!, enrollment, headers);
          this.liveStreams.add(stream); this.observeUsage(device, stream);
          let opened = false;
          stream.onDisconnect = error => { this.io.trace?.('connection', { device, phase: 'disconnected', message: error.message }); this.liveStreams.delete(stream); if (opened && this.connections.get(device) === promise) this.connections.delete(device); };
          try { await stream.open(); if (stream.isClosed || generation !== this.connectionGeneration) throw Error('Codex 连接已取消'); opened = true; this.io.trace?.('connection', { device, phase: 'ready' }); return stream; }
          catch (error) {
            stream.close(); this.liveStreams.delete(stream);
            if (attempt >= 1 || !(error instanceof Error) || !/initialize.*超时|Codex 连接中断|Codex 远程连接失败/.test(error.message)) throw error;
          }
        }
      })().catch(error => { if (this.connections.get(device) === promise) this.connections.delete(device); throw error; });
      this.connections.set(device, promise);
    }
    return promise;
  }
  async inspectPlaceholder(device: string, id: string) {
    const stream = await this.connections.get(device);
    if (!stream || stream.isClosed || this.freshThreads.get(this.threadKey(device, id)) === stream) return;
    return inspectCodexThread(stream, id);
  }
  async sessions(device: string, cursor?: string) {
    const before = new Map(this.readStates);
    const stream = await this.stream(device);
    const names = this.announcedNames.get(stream);
    const previousNames = new Map(names);
    const page = await stream.rpc('thread/list', {
      limit: 50, sortKey: 'updated_at', ...(cursor ? { cursor } : {}),
    }, this.local ? undefined : 90000);
    const recent=this.rollouts.get(stream) ?? new Map();
    this.rollouts.set(stream,recent);
    const threads=currentThreads(page.data).filter(t=>{
      const prev=recent.get(t.id);
      if(prev && (t.updatedAt<prev.updatedAt || (cursor && t.updatedAt===prev.updatedAt)))return false;
      recent.set(t.id,{id:t.id,path:t.path,updatedAt:t.updatedAt,status:t.status});
      if(recent.size>4000)recent.delete(recent.keys().next().value!);
      return true;
    });
    const activity = this.activityFor(device);
    if (activity && stream.codexHome) {
      await Promise.all(threads.map(async (thread:any) => {
        if (thread.status?.type !== 'notLoaded') return;
        if (await activity.read(stream.codexHome!, thread)) thread.status = { type:'active' };
      }));
    }
    if (this.readers.size) for (const t of threads) this.refreshReaders(this.threadKey(device, t.id), t.updatedAt, t.status?.type === 'active');
    const writes: Promise<unknown>[] = [];
    for (const t of threads) {
      const key = device + ':' + t.id;
      if (this.readStates.get(key) === before.get(key)) this.acceptReadState(key, page.readStates?.[t.id]);
      // Offline changes are conditional on the exact receipt the person saw.
      // Never retry a conflict or acknowledge activity that arrived meanwhile.
      const deferred = this.deferredRead.get(key);
      if (deferred) {
        this.deferredRead.delete(key);
        if (deferred.revision === this.readStates.get(key)?.revision)
          writes.push(this.setRead(device, t.id, deferred.read));
      }
    }
    if (writes.length) await Promise.allSettled(writes);
    const items = threads.map((t: any) => {
      const state = this.readStates.get(device + ':' + t.id);
      const name = names?.get(t.id);
      const currentName = codexName(t);
      const newer = name && (name !== previousNames.get(t.id) || !currentName);
      if (name && !newer && name !== currentName) names?.delete(t.id);
      return { ...codexSession(t), ...(newer && { title: name }), ...(state && { unread: state.firstUnread != null }) };
    });
    return { items, has_more: !!page.nextCursor, next_page_token: page.nextCursor };
  }
  async archived(device: string) {
    const page = await (await this.stream(device)).rpc('thread/list', { limit: 100, sortKey: 'updated_at', archived: true });
    return (page.data || []).map((t: any) => String(t.id));
  }
  async archivePage(device: string, cursor?: string) {
    const page = await (await this.stream(device)).rpc('thread/list', { limit: 100, sortKey: 'updated_at', archived: true, ...(cursor && { cursor }) });
    return { items: currentThreads(page.data).map(codexSession), has_more: !!page.nextCursor, next_page_token: page.nextCursor };
  }
  async unarchive(device: string, session: string) {
    const { thread } = await (await this.stream(device)).rpc('thread/unarchive', { threadId: session });
    if (thread?.id !== session) throw Error('Codex 未确认恢复该会话');
    return codexSession(thread);
  }
  private readStates = new Map<string, any>();
  // Codex can still return the exact pre-write receipt after confirming a
  // change. Revisions are opaque. Only that one revision is known to be old.
  private replacedReadRevisions = new Map<string, string>();
  private isReplacedRead(key: string, revision: string | undefined) {
    return revision != null && revision === this.replacedReadRevisions.get(key);
  }
  private acceptReadState(key: string, state: any) {
    if (this.isReplacedRead(key, state?.revision)) return false;
    if (!state || state.revision !== this.readStates.get(key)?.revision) this.replacedReadRevisions.delete(key);
    if (state) this.readStates.set(key, state);
    else this.readStates.delete(key);
    return true;
  }
  private deferredRead = new Map<string, { revision: string; read: boolean }>();
  deferRead(device: string, session: string, read: boolean) {
    const key = device + ':' + session, state = this.readStates.get(key);
    if (state?.revision) this.deferredRead.set(key, { revision: state.revision, read });
  }
  private dispatchConfigs = new Map<string, MCPServer[]>();
  configureDispatch(session: string, servers: MCPServer[]) { if (!this.local) throw new Error('仅支持本机主 Agent'); this.dispatchConfigs.set(session, servers); }
  private dispatchConfig(servers?: MCPServer[]) { return servers?.length ? { mcp_servers: Object.fromEntries(servers.map(s => [s.name, { url: s.url, http_headers: Object.fromEntries(s.headers.map(h => [h.name, h.value])) }])) } : undefined; }
  // The remote daemon can keep the writer after a successful unsubscribe.
  // Scope the unload delay to threads we open, without changing the host's
  // default or replacing the local dispatch server configuration.
  private threadConfig(servers?: MCPServer[]) {
    const dispatch = this.dispatchConfig(servers);
    if (this.subscriptions) return { config: { ...dispatch, thread_unload_delay_secs: 0 } };
    return dispatch ? { config: dispatch } : {};
  }
  private async listModels(stream: AppStream, refresh = false) {
    const known = this.modelLists.get(stream);
    if (!refresh && known && known.until > Date.now()) return known.value;
    const value = (async () => {
      const items = new Map<string, ModelOption>(), seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await stream.rpc('model/list', cursor ? { cursor } : {});
        for (const model of codexModels(page.data)) items.set(model.id, model);
        cursor = page.nextCursor;
        if (!cursor || seen.has(cursor)) break;
        seen.add(cursor);
      } while (seen.size < 32);
      return [...items.values()];
    })();
    this.modelLists.set(stream, { value, until: Date.now() + 60000 });
    const discard = () => { if (this.modelLists.get(stream)?.value === value) this.modelLists.delete(stream); };
    void value.then(rows => { if (!rows.length) discard(); }, discard);
    return value;
  }
  // Profiles depend on project policy. Read lazily without opening a thread
  // or adding an RPC to the model and history bootstrap.
  private profiles = new WeakMap<AppStream, { cwd: string; until: number; result: Promise<ReturnType<typeof codexPermissions>> }>();
  async workspacePermissions(device: string, cwd: string) {
    const stream = await this.stream(device);
    const cached = this.profiles.get(stream);
    if (cached && cached.cwd === cwd && cached.until > Date.now()) return cached.result;
    const result = this.readPermissions(device, stream, cwd);
    this.profiles.set(stream, { cwd, result, until: Date.now() + 30000 });
    try { return await result; }
    catch (error) {
      if (this.profiles.get(stream)?.result === result) this.profiles.delete(stream);
      throw error;
    }
  }
  private async readPermissions(device: string, stream: AppStream, cwd: string) {
    try {
      const profiles = await this.optional<{ data: { id: string; allowed: boolean }[] }>(
        device, 'permissionProfile/list', cwd ? { cwd } : {}, 6000, stream);
      return codexPermissions(profiles.data ?? []);
    } catch (error) {
      // Older app-servers support sandbox modes but predate named profiles.
      if (this.unsupported.get(device)?.has('permissionProfile/list')) return codexPermissions();
      throw error;
    }
  }
  async deviceOptions(device: string, refresh = false): Promise<DeviceOptions> {
    const stream = await this.stream(device);
    // Management does not depend on model discovery. A failed catalog
    // request is evicted by listModels so a retry can recover immediately.
    const models = await this.listModels(stream, refresh).catch(() => []);
    const fallback = models.find(m => m.isDefault);
    return { goal: true, multiProject: true, namedWorkspaces: true, permissions: codexPermissions(), actions: ['archive', 'delete', 'fork', 'rename'], models,
      ...(!models.length && { note: '暂时未获取到 Codex 模型' }), ...(fallback && { defaults: { model: fallback.id, effort: fallback.defaultEffort } }), workspace: true, dispatch: true };
  }
  async projectFolders(device: string, requested?: string) {
    const stream = await this.stream(device);
    const home = stream.codexHome?.replace(/\/+$/, '').match(/^(\/.*)\/\.codex\/?$/)?.[1];
    const path = projectPath(requested ?? home ?? '/');
    // readDirectory can report a directory link as an ordinary folder. Check
    // only the directory being opened, never one round trip per child.
    if (requested && path !== '/') {
      const meta = await stream.rpc('fs/getMetadata', { path });
      if (meta.isSymlink) throw Error('该目录是符号链接，请输入实际项目路径');
      if (!meta.isDirectory) throw Error('请选择文件夹');
    }
    const result = await stream.rpc('fs/readDirectory', { path });
    return projectFolders(path, result.entries.filter((e: any) => e.isDirectory && !e.isSymlink).map((e: any) => e.fileName));
  }
  async checkWorktree(device: string, session: string, cwd: string) {
    const stream = await this.stream(device);
    const [{ thread }, dir, file] = await Promise.all([
      stream.rpc('thread/read', { threadId: session, includeTurns: false }),
      stream.rpc('fs/getMetadata', { path: cwd }),
      stream.rpc('fs/getMetadata', { path: cwd + '/.git' }),
    ]);
    const path = typeof thread?.cwd === 'string' ? thread.cwd : thread?.cwd?.path;
    if (thread?.id !== session || path !== cwd || !dir.isDirectory || dir.isSymlink || !file.isFile || file.isSymlink)
      throw Error('原共享 worktree 已变化，请开启新对话');
  }
  async checkExtraTree(device: string, cwd: string) {
    const stream = await this.stream(device);
    const dir = await stream.rpc('fs/getMetadata', {path:cwd});
    const git = await stream.rpc('fs/getMetadata', {path:cwd + '/.git'});
    if (!dir.isDirectory || dir.isSymlink || !git.isFile || git.isSymlink) throw Error('附加 worktree 已变化');
  }
  async releaseWorktree(device:string,cwd:string,path:string){
    await this.checkExtraTree(device,path);
    await removeCheckout(await this.stream(device),cwd,path);
  }
  async newWorktree(device: string, cwd: string) {
    return newCheckout(await this.stream(device), cwd, this.io.uuid());
  }
  async workspaceSkills(device: string, cwd: string) {
    const stream = await this.stream(device);
    const result = await stream.rpc('skills/list', { cwds: [cwd] });
    return (result.data || []).flatMap((r: any) => r.skills || []).filter((s: any) => s.enabled !== false);
  }
  async createWorkspace(device: string, path: string) { await (await this.stream(device)).rpc('fs/createDirectory', { path, recursive: true }); }
  async lastCompletedTurn(device: string, session: string): Promise<string> {
    const stream = await this.stream(device);
    const page = await stream.rpc('thread/turns/list', {
      threadId: session, limit: 6, sortDirection: 'desc', itemsView: 'summary',
    });
    const turn = page.data?.find((t: any) => t.id && ['completed', 'interrupted', 'failed'].includes(t.status));
    if (!turn) throw Error('还没有已结束的轮次可以分叉');
    return turn.id;
  }
  async sessionAction(device: string, session: string, action: SessionAction, value?: string) {
    const stream = await this.stream(device);
    const result = await stream.rpc(action === 'rename' ? 'thread/name/set' : 'thread/' + action, {
      threadId: session, ...(action === 'rename' ? { name: value } : {}),
      ...(action === 'fork' ? { ...(value && { lastTurnId: value }), excludeTurns: true, deferGoalContinuation: true, ...this.threadConfig() } : {}),
    });
    if (action === 'fork') {
      if (!result?.thread?.id || result.thread.id === session) throw Error('Codex 没有返回独立的分叉会话');
      this.subscriptionsFor(device)?.created(stream, result.thread.id, false);
      const model = result.model || result.thread.model;
      if (model) this.threadModels.set(this.threadKey(device, result.thread.id), model);
      return codexSession(result.thread);
    }
  }
  async setRead(device: string, session: string, read: boolean) {
    const key = device + ':' + session, state = this.readStates.get(key);
    this.deferredRead.delete(key);
    if (!state?.revision) return false;
    if (read && state.firstUnread === null) return true;
    const generation = this.connectionGeneration;
    const result = await (await this.stream(device)).rpc('thread/readState/update', { threadId: session, expectedRevision: state.revision, operation: { type: read ? 'read' : 'unread' } });
    const current = this.readStates.get(key), confirmed = result.readState;
    // The matching notification can precede the RPC response. A different
    // live revision wins, even when its unread flag matches the previous one.
    if (generation !== this.connectionGeneration || !current || !confirmed ||
        (current.revision !== state.revision && current.revision !== confirmed.revision)) return true;
    if (current.revision === state.revision) this.readStates.set(key, confirmed);
    if (confirmed.revision != null && confirmed.revision !== state.revision) {
      this.replacedReadRevisions.delete(key);
      this.replacedReadRevisions.set(key, state.revision);
      if (this.replacedReadRevisions.size > 256) this.replacedReadRevisions.delete(this.replacedReadRevisions.keys().next().value!);
    }
    return true;
  }
  async namedWorkspaces(device: string) {
    const stream = await this.stream(device);
    const rows: NamedWorkspace[] = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await stream.rpc('project/list', { limit: 100, ...(cursor && {cursor}) });
      if (!Array.isArray(page.data)) throw Error('Codex 未返回项目列表');
      for (const p of page.data) {
        try { rows.push(namedWorkspace(p.id, p.name, p.roots.map((r:any) => r.path))); }
        catch { /* Projects without usable filesystem roots cannot be attached. */ }
      }
      cursor = page.nextCursor;
      if (cursor && (seen.has(cursor) || seen.size >= 99)) throw Error('Codex 项目列表不完整');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return rows;
  }
  private async project(device:string, name:string, roots:string[], id?:string) {
    const found = matchWorkspace(await this.namedWorkspaces(device), name, roots, id);
    if (found) return found.id;
    const { project } = await (await this.stream(device)).rpc('project/create', {
      idempotencyKey:this.io.uuid(), name, roots:roots.map(path=>({path})),
    });
    const saved = namedWorkspace(project?.id,project?.name,project?.roots?.map((r:any)=>r.path));
    matchWorkspace([saved],name,roots,saved.id);
    return saved.id;
  }
  async createSession(device: string, cwd: string, options?: CreateOptions) {
    const stream = await this.stream(device);
    if (options?.mcpServers?.length && !this.local) throw new Error('远程 Codex 无法访问本机调度 MCP，请选择本机主 Agent');
    const roots = options?.workspaceRoots;
    const projectId = options?.workspaceName && await this.project(device, workspaceName(options.workspaceName), roots ?? [cwd], options.workspaceId);
    const result = await stream.rpc('thread/start', {
      ...(projectId && {projectId}),
      ...(roots && {runtimeWorkspaceRoots: roots}),
      cwd, ...(options?.model ? { model: options.model } : {}),
      ...this.threadConfig(options?.mcpServers),
      ...codexAccess(options?.permission, 'thread'),
      ...(options?.taskTool ? {dynamicTools:[options.taskTool]} : !this.local && options?.remoteTools ? { dynamicTools: [remoteTool] } : {}),
      ...(options?.mcpServers?.length ? { developerInstructions: dispatchInstructions } : {}),
    });
    if (roots || projectId) {
      try {
        if (projectId && result.thread?.projectId !== projectId) throw Error('Codex 未确认工作区，未发送消息');
        if (roots) confirmRoots(roots, result.runtimeWorkspaceRoots ?? result.thread.environments?.[0]?.runtimeWorkspaceRoots);
      }
      catch (err) {
        await stream.rpc('thread/unsubscribe', {threadId: result.thread.id}).catch(() => {});
        throw err;
      }
    }
    this.rememberHistoryMode(this.threadKey(device, result.thread.id), result.thread);
    this.subscriptionsFor(device)?.created(stream, result.thread.id, true);
    if (options?.mcpServers) this.configureDispatch(result.thread.id, options.mcpServers); this.freshThreads.set(this.threadKey(device, result.thread.id), stream); if (result.model || result.thread.model) this.threadModels.set(this.threadKey(device, result.thread.id), result.model || result.thread.model);
    this.startedSettings.set(this.threadKey(device, result.thread.id), { model: result.model || result.thread.model, effort: result.reasoningEffort ?? undefined, permission: codexPermission(result.approvalPolicy, result.sandbox) });
    return codexSession(result.thread);
  }
  private resume(stream: AppStream, threadId: string, permission?: string, roots?: string[]) {
    const servers = this.dispatchConfigs.get(threadId);
    return stream.rpc('thread/resume', { threadId, ...(roots && {runtimeWorkspaceRoots: roots}), excludeTurns: true, ...this.threadConfig(servers), ...codexAccess(permission, 'thread') });
  }
  async send(device: string, threadId: string, text: string, messageId: string, options?: SendOptions) {
    const stream = await this.stream(device);
    const subscriptions = this.subscriptionsFor(device);
    if (!subscriptions) return this.startTurn(stream, device, threadId, text, messageId, options);
    const attach = async () => {
      try {
        const settings = await this.resume(stream, threadId, options?.permission, options?.workspaceRoots);
        if (options?.workspaceRoots) confirmRoots(options.workspaceRoots, settings.runtimeWorkspaceRoots ?? settings.thread?.environments?.[0]?.runtimeWorkspaceRoots);
        if (settings.model) {
          this.threadModels.set(this.threadKey(device, threadId), settings.model);
          this.settingsWatchers.get(this.threadKey(device, threadId))?.({ model: settings.model, effort: settings.reasoningEffort });
        }
      } catch (error) {
        if (error instanceof Error && codexActiveWriter.test(error.message))
          throw Error(codexWriterConflict);
        throw error;
      }
    };
    return subscriptions.send(stream, threadId, attach,
      () => this.startTurn(stream, device, threadId, text, messageId, options, attach));
  }
  private async reconcileSubmission(stream: AppStream, threadId: string, messageId: string) {
    const page = await stream.rpc('thread/turns/list', {
      threadId, limit: 2, sortDirection: 'desc', itemsView: 'full',
    }, 10000).catch(() => null);
    if (stream.isClosed || !page?.data?.[0]?.id)
      throw Error('无法核实 Codex 是否收到消息，请刷新对话后确认，未自动重发');
    const accepted = page.data.find((turn: any) => turn.items?.some((item: any) =>
      item.type === 'userMessage' && messageId && item.clientId === messageId));
    return { accepted, running: page.data[0].status === 'inProgress' };
  }
  private async messageInput(stream: AppStream, threadId: string, text: string, options?: SendOptions) {
    const paths = await stageCodexFiles(stream, options, () => this.io.randomSecret(), threadId);
    const input: any[] = [{ type: 'text', text: text + textAttachments(options) + mediaSuffix(options, paths), text_elements: [] }];
    for (const a of options?.attachments || []) if (a.mime.startsWith('image/')) input.push({ type: 'image', url: `data:${a.mime};base64,${a.data}` });
    return input;
  }
  private async startTurn(stream: AppStream, device: string, threadId: string, text: string, messageId: string, options?: SendOptions, reattach?: () => Promise<void>) {
    const input = await this.messageInput(stream, threadId, text, options);
    if (options?.skill) input.push({ type: 'skill', name: options.skill.name, path: options.skill.path });
    if (options?.goal) await this.goal(device, threadId, options.goal);
    const extra: any = {};
    if (options?.model) extra.model = options.model;
    if (options?.effort) extra.effort = options.effort;
    Object.assign(extra, codexAccess(options?.permission, 'turn'));
    if (options?.workspaceRoots) {
      extra.runtimeWorkspaceRoots = options.workspaceRoots;
      if (extra.sandboxPolicy?.type === 'workspaceWrite') extra.sandboxPolicy = {...extra.sandboxPolicy, writableRoots: options.workspaceRoots.slice(1)};
    }
    if (options?.plan != null || options?.mode) {
      const models = await this.listModels(stream), model = options.model || this.threadModels.get(this.threadKey(device, threadId)) || models.find(m => m.isDefault)?.id || models[0]?.id;
      if (!model) throw new Error('无法确定计划模式使用的模型');
      const listed = models.find(m => m.id === model);
      extra.collaborationMode = { mode: options?.plan || options?.mode === 'plan' ? 'plan' : 'default', settings: { model, reasoning_effort: options?.effort || listed?.defaultEffort || 'medium', developer_instructions: null } };
    }
    const start = () => stream.rpc('turn/start', { threadId, clientUserMessageId: messageId, input, ...extra });
    const result = await start().catch(async error => {
      // An unload can race a cached writer. Only retry an explicit rejection
      // of this turn/start. Never repeat attachment uploads or goal changes.
      if (!reattach || !unloadedThread(error, threadId) || stream.isClosed) throw error;
      const head = await this.reconcileSubmission(stream, threadId, messageId);
      if (head.accepted) {
        // The writer is gone. Follow the stored turn without holding a
        // subscription that will never receive another completion event.
        this.subscriptionsFor(device)?.event(stream, 'thread/closed', threadId);
        this.refreshReaders(this.threadKey(device, threadId), 0, true);
        return { turn: head.accepted };
      }
      if (head.running) throw Error(codexWriterConflict);
      await reattach();
      if (stream.isClosed || !this.holdsThread(threadId, device)) throw Error('Codex 连接已断开');
      return start();
    });
    this.freshThreads.delete(this.threadKey(device, threadId)); if (options?.model) this.threadModels.set(this.threadKey(device, threadId), options.model);
    if (options && (options.model || options.effort || options.permission || extra.collaborationMode)) this.settingsWatchers.get(this.threadKey(device, threadId))?.({ model: options.model, effort: options.effort, permission: options.permission, ...(extra.collaborationMode && {plan_mode: extra.collaborationMode.mode === 'plan'}) });
    return result;
  }
  async quota(device: string) {
    const stream = await this.stream(device);
    return readAccountQuota(stream.rpc('account/rateLimits/read', { excludeResetCreditDetails: true }).then(codexQuota),
      stream.rpc('account/read', { refreshToken: false }, 10000).then(codexQuotaAccount));
  }
  async usageSummary(device: string) {
    const result = await (await this.stream(device)).rpc('command/exec', {
      command: ['python3', '-c', codexUsageQuery], timeoutMs: 10000, outputBytesCap: 3_000_000,
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    });
    return parseCodexUsage(result);
  }
  async usageBreakdown(device: string, rows: CodexUsageRow[], update: (rows: CodexUsageRow[]) => void) {
    const stream = await this.stream(device), generation = this.generation;
    const result = await this.usageDetails.read(device, rows, (method, params, timeout) => stream.rpc(method, params, timeout), found => { if (this.generation === generation) update(found); });
    if (!result.matched && rows.length && (result.issues['no-data'] || result.issues.unsupported || result.issues.auth)) {
      try {
        const consumer = await this.consumerUsage(rows.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 3));
        if (generation === this.generation) result.consumer = { sampled: consumer.rows.length, available: consumer.rows.filter(r => r.status === 'available' || r.status === 'partial').length, asOf: consumer.asOf };
      } catch { /* Preserve the precise RPC result; never turn a failed lookup into zero spend. */ }
    }
    return result;
  }
  private async consumerUsage(rows: CodexUsageRow[]) {
    const generation = this.generation;
    let headers: Record<string, string>;
    if (this.local) {
      const login = await this.io.readDesktopLogin?.();
      if (!login || login.expiresAt <= Date.now()) throw new Error('本机 Codex 登录暂不可用');
      const identity = identityOf(login.accessToken), account = identity.chatgpt_account_id || identity.account_id;
      if (!account) throw new Error('本机 Codex 登录缺少账号标识');
      headers = { Authorization: `Bearer ${login.accessToken}`, 'ChatGPT-Account-Id': account, originator: 'agent_connect' };
    } else headers = await this.authHeaders();
    const payload = consumerUsageRequest(rows), key = headers['ChatGPT-Account-Id'] + '/' + JSON.stringify(payload);
    const saved = this.consumerUsageCache.get(key); if (saved && saved.until > Date.now()) return saved.result;
    const response = await this.json(codexConsumerUsageURL, payload, { ...headers, 'User-Agent': 'agent-connect/0.4.0' });
    if (response.status !== 200) throw new Error(`Codex 个人套餐用量返回 ${response.status}`);
    const result = parseConsumerUsage(response.data, payload.threads.map(t => t.thread_id));
    if (generation === this.generation) { if (this.consumerUsageCache.size > 32) this.consumerUsageCache.clear(); this.consumerUsageCache.set(key, { until: Date.now() + 300000, result }); }
    return result;
  }
  // Read-only diagnostic. The newest index rows test a different cohort from
  // the UI's largest-counter-first enrichment. No thread content / resume.
  async usageProtocolProbe(device: string) {
    const stream = await this.stream(device);
    const account = await stream.rpc('account/read', { refreshToken: false }, 15000).then(r => ({ type: r.account?.type, requiresOpenaiAuth: r.requiresOpenaiAuth }), error => ({ issue: codexUsageError(error) }));
    const rows = (await this.usageSummary(device)).slice(0, 6);
    const results: any[] = [];
    for (let i = 0; i < rows.length; i += 2) {
      results.push(...await Promise.all(rows.slice(i, i + 2).map(async row => {
        try {
          const result = await stream.rpc('account/usage/read', { threadId: row.session }, 15000);
          const split = codexUsageSplit(result, row.session);
          return { recent: !!row.updatedAt, indexTotal: row.total, responseFields: Object.keys(result || {}), threadUsage: result?.threadUsage === null ? 'null' : result?.threadUsage === undefined ? 'absent' : 'present', groups: result?.threadUsage?.groups?.length, split: split || null };
        } catch (error) { return { issue: codexUsageError(error) }; }
      })));
    }
    const profile = await stream.rpc('account/usage/read', {}, 15000).then(r => ({ fields: Object.keys(r || {}), summaryFields: Object.keys(r?.summary || {}), lifetimeTokens: r?.summary?.lifetimeTokens, dailyBuckets: r?.dailyUsageBuckets?.length }), error => ({ issue: codexUsageError(error) }));
    const consumer = await this.consumerUsage(rows).then(r => ({ asOf: r.asOf, rows: r.rows.map(({ session: _, ...row }) => row) }), error => ({ issue: codexUsageError(error) }));
    return { account, sampled: rows.length, results, profile, consumer };
  }
  async mcpStatus(device: string, session: string) {
    const rpc = await this.stream(device), rows: { name: string; status: string; tools: number }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await rpc.rpc('mcpServerStatus/list', { threadId: session, limit: 100, ...(cursor ? { cursor } : {}) });
      rows.push(...(result.data || []).map((v: any) => ({ name: v.name, status: v.authStatus === 'notLoggedIn' ? '需要登录' : '已配置', tools: Object.keys(v.tools || {}).length })));
      if (!result.nextCursor || result.nextCursor === cursor) break; cursor = result.nextCursor;
    }
    return rows;
  }
  // The filesystem API is device-scoped, so validate each component before
  // following a user-facing workspace path. Never attach to a thread for I/O.
  private async workspacePath(device: string, cwd: string, path: string) {
    if (!cwd.startsWith('/') || cwd === '/' || (path !== cwd && !path.startsWith(cwd + '/')) || path.split('/').includes('..')) throw Error('文件不在项目内');
    const stream = await this.stream(device);
    // macOS exposes /tmp through a system symlink. Validate and use the
    // physical path on the serving device, including both parent directories.
    if (cwd === '/tmp' && stream.platformOs === 'macos') {
      cwd = '/private';
      path = '/private' + path;
    }
    let at = cwd, meta;
    for (const part of ['', ...path.slice(cwd.length).split('/').filter(Boolean)]) {
      if (part) at += '/' + part;
      meta = await stream.rpc('fs/getMetadata', { path: at });
      if (meta.isSymlink || (at !== path && !meta.isDirectory)) throw Error('不支持通过符号链接访问项目文件');
    }
    return { stream, meta, path };
  }
  async directory(device: string, cwd: string, path: string) {
    const { meta, path: resolved } = await this.workspacePath(device, cwd, path);
    if (!meta.isDirectory) throw Error('不是文件夹');
    const result = await this.optional<{ entries: any[] }>(device, 'fs/readDirectory', { path: resolved });
    return { entries: result.entries.slice(0, 2000).map((e: any) => ({
      name: e.fileName, type: e.isDirectory ? 'directory' : e.isFile ? 'file' : 'other',
    })), truncated: result.entries.length > 2000 };
  }
  // A viewed attachment can be outside the project. Only Codex's own
  // session directories on this device are eligible, never arbitrary /tmp.
  async readSessionImage(device: string, session: string, path: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(session) || !/\.(png|jpe?g|webp|gif)$/i.test(path) ||
        !path.startsWith('/') || /[\\\x00-\x1f]/.test(path) || path.split('/').slice(1).some(p => !p || p === '.' || p === '..'))
      throw Error('无效的会话图片路径');
    const home = (await this.stream(device)).codexHome?.replace(/\/+$/, '');
    const roots: [string, string][] = [['/private/tmp', 'agent-connect'], ['/tmp', 'agent-connect']];
    if (home?.startsWith('/') && !home.split('/').includes('..'))
      for (const dir of ['attachments', 'sessions/agent-connect', 'generated_images']) roots.push([home, dir]);
    const root = roots.find(([base, dir]) => path.startsWith(base + '/' + dir + '/' + session + '/'));
    if (!root) throw Error('图片不属于此会话');
    return this.readFile(device, session, path, root[0]);
  }
  async readFile(device: string, _session: string, path: string, cwd: string) {
    const { stream, meta, path: resolved } = await this.workspacePath(device, cwd, path);
    if (!meta.isFile) throw Error('请选择普通文件');
    if (meta.sizeBytes > 8 * 1024 * 1024) throw Error('文件超过 8 MB 预览上限');
    return checkedArtifact(await stream.rpc('fs/readFile', { path: resolved }));
  }
  canQueue(device:string,session:string) {
    return this.holdsThread(session,device);
  }
  async watchFiles(device:string,cwd:string,path:string,watchId:string,changed:()=>void,disconnected:()=>void) {
    const {stream,meta,path:resolved}=await this.workspacePath(device,cwd,path);
    if (meta.isDirectory) throw Error('只能监听项目文件');
    const off=stream.subscribe(m=>{
      if (m.method==='fs/changed' && m.params?.watchId===watchId && m.params.changedPaths?.includes(resolved)) changed();
    });
    const closed=stream.subscribeClose(disconnected);
    try { await this.optional(device,'fs/watch',{path:resolved,watchId},10000,stream); }
    catch (e) { off();closed();throw e; }
    return async ()=>{
      off();closed();
      if (!stream.isClosed) await stream.rpc('fs/unwatch',{watchId},5000);
    };
  }
  async native(device: string, session: string, cwd: string, action: NativeRequest) {
    if(action.op==='accountTotals') {
      return codexUsageSplit(await this.optional(device,'account/usage/read',{threadId:session},6000),session);
    }
    // Queue writes are persisted by Codex even when another process owns the
    // thread. Starting a specific queued submission still requires its writer.
    const subscriptions = this.subscriptionsFor(device);
    if (action.op === 'start' && subscriptions) {
      const stream = await this.stream(device);
      return subscriptions.send(stream, session, async () => {
        try { await this.resume(stream,session); }
        catch (error) {
          if (error instanceof Error && codexActiveWriter.test(error.message))
            throw Error('原 Codex 窗口仍在使用此对话，消息已保留在队列中。');
          throw error;
        }
      }, () => codexNative((method,params) => this.optional(device,method,params,undefined,stream),session,cwd,action));
    }
    return codexNative((method, params) => this.optional(device, method, params), session, cwd, action);
  }
  async capabilities(device: string, session: string, cwd: string): Promise<AgentCapabilities> {
    const stream = await this.stream(device);
    if (this.subscriptions) {
      // Keep discovery off the history and first-send path. The DSH controls
      // and skill catalog request the full snapshot on demand.
      return { ...this.attachmentCapabilities, permissions: codexPermissions(), skills: [], modes: [], models: await this.listModels(stream).catch(() => []),
        plan: false, goal: false, compact: !this.unsupported.get(device)?.has('thread/compact/start'), workspaceFiles: !this.unsupported.get(device)?.has('fs/readDirectory'), workspaceDiff: !this.unsupported.get(device)?.has('gitDiffToRemote') };
    }
    return this.controls(device, session, cwd);
  }
  async controls(device: string, session: string, cwd: string): Promise<AgentCapabilities> {
    const stream = await this.stream(device);
    const [skills, modes, models, goal] = await Promise.allSettled([stream.rpc('skills/list', { cwds: [cwd] }), stream.rpc('collaborationMode/list', {}), this.listModels(stream), stream.rpc('thread/goal/get', { threadId: session })]);
    return { goalControl: goal.status === 'fulfilled', permissions: codexPermissions(), ...this.attachmentCapabilities, skills: skills.status === 'fulfilled' ? (skills.value.data || []).flatMap((r: any) => r.skills || []).filter((s: any) => s.enabled !== false).map((s: any) => ({ name: s.name, description: s.description || '', path: s.path })) : [],
      modes: modes.status === 'fulfilled' ? (modes.value.data || []).map((m: any) => ({ id: m.mode || m.name, name: m.name || m.mode })) : [], models: models.status === 'fulfilled' ? models.value : [],
      plan: modes.status === 'fulfilled' && (modes.value.data || []).some((m: any) => m.mode === 'plan'), goal: goal.status === 'fulfilled',
      review: !this.unsupported.get(device)?.has('review/start'), steer: !this.unsupported.get(device)?.has('turn/steer'), rollback: !this.unsupported.get(device)?.has('thread/rollback'), workspaceFiles: !this.unsupported.get(device)?.has('fs/readDirectory'), workspaceDiff: !this.unsupported.get(device)?.has('gitDiffToRemote'), compact: !this.unsupported.get(device)?.has('thread/compact/start'), ...(this.readOnly.get(session) ? { readOnly: codexActiveWriterStatus } : {}) };
  }
  private readOnly = new Map<string, boolean>();
  // A method rejected as unknown is hidden for the rest of this connection.
  private unsupported = new Map<string, Set<string>>();
  private async optional<T>(device: string, method: string, params: unknown, timeout?: number, attached?: AppStream): Promise<T> {
    if (this.unsupported.get(device)?.has(method)) throw new Error('这台主机的 Codex 版本不支持此操作');
    try { return await (attached ?? await this.stream(device)).rpc(method, params, timeout); }
    catch (error: any) {
      if (error?.code === -32601 || /method not found|unknown (variant|method)|is not implemented yet/i.test(error?.message || '')) { const set = this.unsupported.get(device) || new Set<string>(); set.add(method); this.unsupported.set(device, set); throw new Error('这台主机的 Codex 版本不支持此操作'); }
      throw error;
    }
  }
  // Native title writes arrive through thread/name/updated. An initial read
  // also covers a name assigned before the new thread was registered in the hub.
  async initialTitle(device: string, threadId: string) {
    const stream = await this.connections.get(device);
    if (!stream || stream.isClosed) return null;
    const { thread } = await stream.rpc('thread/read', { threadId, includeTurns: false }, 5000);
    if (stream.isClosed || thread?.id !== threadId) return null;
    return thread.name?.trim() || thread.title?.trim() || null;
  }

  // Prediction uses the stream that delivered the completion. It must
  // never open a socket, resume a thread or delay the normal writer release.
  async predictPrompt(device: string, threadId: string, turn: Turn, signal: AbortSignal) {
    const stream = await this.connections.get(device);
    const method = 'thread/prediction/request', sourceTurnId = turn.turn_id;
    if (!stream || stream.isClosed || signal.aborted) return null;
    if (this.unsupported.get(device)?.has(method)) return null;
    return new Promise<string | null>(resolve => {
      const cancel = () => finish(null);
      let finished = false;
      const timer = setTimeout(cancel, 20000);
      const off = stream.subscribe(({ method, params }) => {
        if (method !== 'thread/prediction/updated' || params?.threadId !== threadId || params.sourceTurnId !== sourceTurnId) return;
        const result = params.result;
        finish(result?.type === 'completed' && typeof result.text === 'string' ? result.text : null);
      });
      const close = stream.subscribeClose(cancel);
      function finish(text: string | null) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        off();
        close();
        signal.removeEventListener('abort', cancel);
        resolve(text);
      }
      signal.addEventListener('abort', cancel, { once: true });
      void this.optional(device, method, { threadId, sourceTurnId }, 10000, stream).catch(cancel);
    });
  }
  async review(device: string, session: string, target: ReviewTarget, detached = false) {
    const result: any = await this.optional(device, 'review/start', { threadId: session, target, ...(detached ? { delivery: 'detached' } : {}) });
    return { reviewThreadId: result?.reviewThreadId || session };
  }
  // A stale inProgress flag on an interrupted turn must not win over the tail.
  private syncActive(key: string, turns: Turn[]) {
    const last = turns.at(-1);
    if (last?.status === 'running') {
      this.activeTurns.set(key, last.turn_id);
      return last;
    }
    this.activeTurns.delete(key);
  }
  async steer(device: string, session: string, text: string, messageId: string, options?: SendOptions) {
    const key = this.threadKey(device, session);
    const inactive = () => Object.assign(Error('当前没有正在运行的任务，请直接发送消息'), { code: 'turn-inactive' });
    if (!this.activeTurns.has(key)) throw inactive();
    const stream = await this.stream(device);
    const input = await this.messageInput(stream, session, text, options);
    // Resolve after staging attachments. An answer belongs only to the turn
    // which asked the question, even if a new turn has since started.
    let target = this.activeTurns.get(key);
    if (!target || (options?.replyTurnId && target !== options.replyTurnId)) throw inactive();
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.optional(device, 'turn/steer', {
          threadId: session, expectedTurnId: target, clientUserMessageId: messageId, input,
        }, undefined, stream);
      } catch (error: any) {
        if (unloadedThread(error, session) && !stream.isClosed) {
          this.refreshReaders(key, 0, true);
          const head = await this.reconcileSubmission(stream, session, messageId);
          if (head.accepted) return { turnId: head.accepted.id };
          if (this.local?.activity && this.pairedWriter && stream.codexHome && this.activeTurns.get(key) === target) {
            const meta = await stream.rpc('thread/read', {threadId:session,includeTurns:false},5000).catch(()=>null);
            const thread = meta?.thread;
            if (thread?.id === session && thread.path && thread.status?.type === 'notLoaded') {
              const live = await this.local.activity.read(stream.codexHome,thread);
              if (target && live?.turn === target) {
                const owner = await this.pairedWriter(stream.codexHome,thread.path,session,target);
                if (owner && !owner.isClosed && !stream.isClosed && this.activeTurns.get(key) === target) {
                  // The first server explicitly rejected the write. Preserve
                  // the original ID, attachments and turn, even for questions.
                  return owner.rpc('turn/steer', {
                    threadId: session, expectedTurnId: target, clientUserMessageId: messageId, input,
                  });
                }
                if (!options?.replyTurnId) throw Object.assign(
                  Error('当前任务在另一个 Codex 窗口运行，请在主机的「远程 Agent」中配对并连接该窗口'),
                  { code: 'turn-inactive' },
                );
              }
            }
          }
          if (options?.replyTurnId) throw Error('未连接到正在运行这一轮的 Codex。请在主机的「远程 Agent」中配对当前 Codex 窗口后重试，回答未发送。');
          throw inactive();
        }
        const message = String(error?.message || '');
        const mismatch = /expected active turn id [`'"]?([\w-]+)[`'"]? but found [`'"]?([\w-]+)/i.exec(message);
        // Never retry a timeout or a transport error: it may have been delivered.
        if (!mismatch && !/^(?:no active turn|thread has no active turn)\b/i.test(message)) throw error;
        this.refreshReaders(key, 0, true);
        if (!mismatch || attempt || options?.replyTurnId || stream.isClosed || mismatch[1] !== target) throw inactive();
        // The server explicitly rejected the precondition. Confirm the current
        // head on the same thread and connection, never trust IDs in error text.
        const page = await stream.rpc('thread/turns/list', {
          threadId: session, limit: 1, sortDirection: 'desc', itemsView: 'full',
        }).catch(() => null);
        const head = page?.data?.[0], current = this.activeTurns.get(key);
        if (!current || stream.isClosed || head?.status !== 'inProgress' || !head.id ||
            head.id !== mismatch[2] || head.id === target || (current !== target && current !== head.id)) throw inactive();
        target = head.id;
        this.activeTurns.set(key, head.id);
      }
    }
  }
  private paginated = new Set<string>();
  private rememberHistoryMode(key: string, thread: any) {
    if (thread?.historyMode === 'paginated' && !thread.ephemeral) this.paginated.add(key);
    else this.paginated.delete(key);
  }
  canRevert(device: string, session: string) {
    return this.paginated.has(this.threadKey(device, session)) && !this.unsupported.get(device)?.has('thread/revert');
  }
  async revert(device: string, session: string, beforeTurnId: string, expectedTail: string) {
    if (!beforeTurnId || !expectedTail || !this.canRevert(device, session)) throw Error('该 Codex 会话不支持按消息撤回');
    const key = this.threadKey(device, session);
    if (this.activeTurns.has(key)) throw Error('请先停止当前任务');
    const stream = await this.stream(device);
    const edit = async () => {
      const page = await stream.rpc('thread/turns/list', { threadId: session, limit: 1, sortDirection: 'desc', itemsView: 'summary' });
      const last = page.data?.[0];
      if (last?.id !== expectedTail) throw Error('对话已变化，请重新选择撤回位置');
      if (this.activeTurns.has(key) || !['completed', 'interrupted', 'failed'].includes(last.status)) throw Error('请先停止当前任务');
      // Never retry a destructive request or translate a stale ID into a count.
      await this.optional(device, 'thread/revert', { threadId: session, beforeTurnId }, undefined, stream);
      this.historyPages.delete(key);
    };
    const subscriptions = this.subscriptionsFor(device);
    if (!subscriptions) return edit();
    await subscriptions.send(stream, session, async () => {
      const { thread } = await this.resume(stream, session);
      this.rememberHistoryMode(key, thread);
    }, async () => {
      if (!this.canRevert(device, session)) throw Error('该 Codex 会话不支持按消息撤回');
      await edit();
    }, 'revert');
  }
  async rollback(device: string, session: string, turns: number) {
    if (!Number.isInteger(turns) || turns < 1 || turns > 50) throw new Error('回退轮数无效');
    if (this.activeTurns.has(this.threadKey(device, session))) throw new Error('请先停止当前任务');
    return this.optional(device, 'thread/rollback', { threadId: session, numTurns: turns });
  }
  // Codex summarizes on its own; thread/compact/start takes no instructions.
  async compact(device: string, session: string, instruction?: string) {
    if (instruction?.trim()) throw new Error('Codex 不支持自定义压缩说明');
    return this.optional(device, 'thread/compact/start', { threadId: session });
  }
  async workspaceDiff(device: string, cwd: string, session?: string, forge = false) {
    const result: any = await this.optional(device, 'gitDiffToRemote', { cwd }, 30000);
    if (!result?.sha || typeof result.diff !== 'string') throw Error('Codex 未返回 Git 基准和差异');
    const thread = forge && session ? await (await this.stream(device)).rpc('thread/read', { threadId: session, includeTurns: false }).catch(() => undefined) : undefined;
    const git = thread?.thread?.gitInfo;
    return { ...(forge && { branch: git?.branch, remote: git?.originUrl, commit: git?.sha }), sha: String(result.sha), diff: result.diff };
  }
  async goal(device: string, session: string, objective?: string) { return (await this.stream(device)).rpc(objective ? 'thread/goal/set' : 'thread/goal/get', { threadId: session, ...(objective ? { objective } : {}) }); }
  async abort(device: string, threadId: string) { const turnId = this.activeTurns.get(this.threadKey(device, threadId)); if (!turnId) throw new Error('没有正在运行的任务，请刷新状态'); return (await this.stream(device)).rpc('turn/interrupt', { threadId, turnId }); }
  async answer(device: string, session: string, interaction: string, body: any) {
    const key = this.approvalKey(device, session, interaction);
    const request = this.approvals.get(key); if (!request) throw new Error('审批已过期，请刷新会话');
    let result: any; const approved = body.decision === 'approved', cancelled = body.decision === 'cancelled' || body.dismissed === true;
    if (request.method === 'item/permissions/requestApproval') result = { permissions: approved ? request.params.permissions || {} : {}, scope: approved && body.scope === 'session' ? 'session' : 'turn' };
    else if (request.method === 'mcpServer/elicitation/request') {
      const accept = approved ? elicitationAccept(request.params) : undefined;
      if (approved && !accept) throw new Error('此 MCP 表单请在 Codex 桌面端填写，或选择拒绝');
      result = accept || { action: cancelled ? 'cancel' : 'decline' };
    } else if (request.method === 'execCommandApproval' || request.method === 'applyPatchApproval') result = { decision: approved ? (body.scope === 'session' ? 'approved_for_session' : 'approved') : cancelled ? 'abort' : 'denied' };
    else if (request.method.endsWith('/requestApproval')) {
      const remember = approved && body.scope === 'remember' ? rememberDecision(request.params) : undefined;
      if (approved && body.scope === 'remember' && !remember) throw new Error('这次审批没有可记住的规则');
      if (approved && body.scope === 'session' && !sessionAllowed(request.method, request.params)) throw new Error('这次审批只能单次批准');
      result = { decision: remember || (approved ? (body.scope === 'session' ? 'acceptForSession' : 'accept') : cancelled ? 'cancel' : 'decline') };
    } else if (request.method === 'item/tool/requestUserInput') {
      const answers: Record<string, { answers: string[] }> = {};
      for (const question of request.params.questions || []) { const answer = body.answers?.[question.id]; answers[question.id] = { answers: answer?.kind === 'other' ? [answer.text] : answer?.kind === 'multi' ? answer.option_ids : answer?.kind === 'multiWithOther' || answer?.kind === 'multi_with_other' ? [...(answer.option_ids || []), ...(answer.other_text?.trim() ? [answer.other_text.trim()] : [])] : answer?.option_id ? [answer.option_id] : [] }; }
      result = { answers };
    } else throw new Error('此审批类型请在 Codex 桌面端处理');
    request.stream.respond(request.id, result); this.approvals.delete(key);
  }
  async terminals(device: string, threadId: string, cursor?: string) {
    return (await this.stream(device)).rpc('thread/backgroundTerminals/list', { threadId, cursor, limit: 50 });
  }
  async terminateTerminal(device: string, threadId: string, processId: string, itemId: string) {
    let cursor: string | undefined;
    const visited = new Set<string>();
    do {
      const page = await this.terminals(device, threadId, cursor);
      if (page.data.some((t:any) => t.processId === processId && t.itemId === itemId)) {
        const result = await (await this.stream(device)).rpc('thread/backgroundTerminals/terminate', { threadId, processId });
        if (!result.terminated) throw Error('进程已结束或未能停止');
        return result;
      }
      if (!page.nextCursor || visited.has(page.nextCursor) || visited.size >= 50) break;
      visited.add(page.nextCursor);
      cursor = page.nextCursor;
    } while (cursor);
    throw Error('后台进程已变化，请刷新');
  }
  async childHistory(device: string, session: string, child: string, cursor?: string) {
    const stream = await this.stream(device);
    const { thread } = await stream.rpc('thread/read', { threadId: child, includeTurns:false });
    if ((thread?.parentThreadId || thread?.source?.subAgent?.thread_spawn?.parent_thread_id) !== session)
      throw Error('无法核对该子 Agent 的父会话');
    const page = await stream.rpc('thread/turns/list', { threadId: child, cursor, limit: 6, sortDirection:'desc', itemsView:'full' });
    return { turns: page.data.slice().reverse().map(codexTurn), cursor:page.nextCursor, name:thread.agentNickname, status:thread.status?.type };
  }
  // Resolve the parent from the server, never from a browser-provided path or thread ID.
  async parentHistory(device: string, session: string, cursor?: string) {
    const stream = await this.stream(device);
    const { thread } = await stream.rpc('thread/read', { threadId: session, includeTurns: false });
    if (!thread?.forkedFromId) return null;
    const page = await stream.rpc('thread/turns/list', { threadId: thread.forkedFromId, cursor, limit: 6, sortDirection: 'desc', itemsView: 'full' });
    return { id: thread.forkedFromId, turns: page.data.slice().reverse().map(codexTurn), cursor: page.nextCursor };
  }
  async older(device: string, session: string, _agent: string, ordinal: number): Promise<{ turns: Turn[]; has_more: boolean }> {
    const key = this.threadKey(device, session);
    const pages = this.historyPages.get(key);
    // A cache hit can retain part of the page immediately before the fresh
    // cursor. Seek from the closest known anchor and skip that overlap.
    let anchor = pages?.has(ordinal) ? ordinal : Math.min(...[...(pages?.keys() ?? [])].filter(n => n > ordinal));
    while (pages && anchor - ordinal <= 32) {
      const cursor = pages.get(anchor);
      if (!cursor) break;
      const stream = await this.stream(device);
      const page = await shrinking(limit => stream.rpc('thread/turns/list', {
        threadId: session, cursor, limit, sortDirection: 'desc', itemsView: 'full',
      }), 8 + anchor - ordinal);
      if (this.historyPages.get(key) !== pages || !page.data.length) break;
      const skip = anchor - ordinal;
      anchor -= page.data.length;
      this.rememberPage(key, anchor, page.nextCursor);
      if (page.data.length > skip) {
        const turns = page.data.slice(skip).reverse().map((t: any, i: number) => codexTurn(t, anchor + i));
        return { turns, has_more: !!page.nextCursor };
      }
      if (!page.nextCursor || page.nextCursor === cursor) break;
    }
    return { turns: [], has_more: false };
  }
  watch(device: string, session: string | undefined, onFrame: (frame: Frame) => void, onStatus: (status: string) => void, progressive=false) {
    const key = this.threadKey(device, session ?? '');
    let stopped = false, connecting = false, unclose: (() => void) | undefined, unsubscribe: (() => void) | undefined, timer: ReturnType<typeof setTimeout>, attempts = 0, ordinal = 0; const ordinals = new Map<string, number>();
    let unpark: (() => void) | undefined, latestTurn: string | undefined;
    let stopReading: (() => void) | undefined, restoreActive = false;
    const details = session && this.subscriptions && (progressive || !this.local) ? new CodexDetails(session) : undefined;
    const reportSettings = (settings: { model?: string; effort?: string; permission?: string }) => { if (!stopped && session) onFrame({ session_id: session, agent_id: 'main', type: 'model', ...settings }); };
    if (session) this.settingsWatchers.set(key, reportSettings);
    // Watchers of one host share a gate: a fatal error parks every watcher until
    // an explicit user action; retryable errors share one jittered backoff.
    const schedule = (error?: unknown) => {
      clearTimeout(timer); if (stopped) return;
      const state = error === undefined ? this.gates.check(device) : this.gates.failure(device, error);
      if (state.fatal) { onStatus(state.fatal); unpark?.(); unpark = this.gates.park(device, () => { unpark = undefined; if (!stopped) void connect(); }); return; }
      attempts++; timer = setTimeout(connect, Math.max(state.wait, 250));
    };
    const connect = async () => {
      if (stopped || connecting) return;
      const gate = this.gates.check(device);
      if (gate.fatal || gate.wait > 0) { schedule(); return; }
      clearTimeout(timer); connecting = true;
      onStatus(attempts ? '正在重连' : '正在连接');
      try {
        const stream = await this.stream(device); if (stopped) return;
        stopReading?.(); unsubscribe?.(); unclose?.();
        for (const [id, request] of this.approvals) if (request.device === device && threadOf(request.params) === session) this.approvals.delete(id);
        unclose = stream.subscribeClose(error => { if (!stopped) { stopReading?.(); onStatus(error.message); unsubscribe?.(); schedule(error); } });
        const clock=new DecodeClock();
        const queued: any[] = []; let loading = !!session;
        const handle = (message: any) => {
          if (stopped) return;
          const p = message.params || {}, method = message.method;
          // Device-wide notifications can identify a user send without
          // loading, resuming or claiming the thread.
          if (!session && p.threadId && p.item?.type === 'userMessage' &&
              (method === 'item/started' || (method === 'item/completed' && p.item.startedAtMs > 0)))
            onFrame({ type: 'item.started', session_id: p.threadId, turn_id: p.turnId, item: {
              type: 'user_message', item_id: p.item.id, created_at: p.item.startedAtMs,
            } });
          if (!session && p.threadId && (method === 'turn/started' || method === 'turn/completed')) {
            const user = p.turn?.items?.findLast((item: any) => item.type === 'userMessage');
            if (user && (user.startedAtMs > 0 || p.turn.startedAt > 0))
              onFrame({ type: 'item.started', session_id: p.threadId, turn_id: p.turn.id, item: {
                type: 'user_message', item_id: user.id, created_at: user.startedAtMs || p.turn.startedAt,
              } });
          }
          if (!session && method === 'thread/status/changed' && p.threadId && p.status)
            onFrame({type:'threadStatus',session_id:p.threadId,running:p.status.type==='active',pending:!!pendingFlag(p.status), pendingKind:pendingFlag(p.status)});
          if (method === 'thread/started' && listedCodexThread(p.thread) &&
              (!this.subscriptions || !session || p.thread.id === session)) {
            const title = this.announcedNames.get(stream)?.get(p.thread.id);
            onFrame({ type: 'session', change: 'created', session: {
              ...codexSession(p.thread), ...(title && { title }),
            } });
          }
          // Read revisions belong to the device stream, not just the selected
          // thread. Apply them even during bootstrap so a subsequent read
          // receipt never uses the stale revision from thread/list.
          if (method === 'thread/readState/changed' && p.threadId && p.readState) {
            if (this.isReplacedRead(device + ':' + p.threadId, p.readState.revision)) return;
            if (!session || session === p.threadId) onFrame({ session_id: p.threadId, agent_id: 'main', type: 'read_state', unread: p.readState.firstUnread != null });
            return;
          }
          if ((method === 'thread/archived' || method === 'thread/deleted') && p.threadId && (session === undefined || session === p.threadId)) onFrame({ type: 'session', change: method === 'thread/archived' ? 'archived' : 'deleted', session: { id: p.threadId } });
          if (threadOf(p) !== session) return;
          if (session && this.subscriptions) {
            if (method === 'turn/started') restoreActive = this.holdsThread(session, device);
            if (method === 'turn/completed') restoreActive = false;
            if (method === 'thread/status/changed' && p.status?.type === 'active') this.refreshReaders(key, 0, true);
          }
          if (loading) { queued.push(message); return; }
          const base = { session_id: session, agent_id: 'main' };
          const notice = (id: string, name: string, text: string, detail = '', turn = p.turnId || latestTurn) => { if (turn) onFrame({ ...base, type: 'item.started', turn_id: turn, item: codexNotice(id, name, text, detail) }); };
          if (method === 'thread/queue/changed') onFrame({ ...base, type: 'queue.changed' });
          if (method === 'turn/plan/updated') onFrame({ ...base, type: 'plan', turn_id: p.turnId, entries: p.plan || [], explanation: p.explanation });
          if (method === 'thread/goal/updated') onFrame({ ...base, type: 'goal', goal: p.goal });
          if (method === 'thread/goal/cleared') onFrame({ ...base, type: 'goal', goal: null });
          const sample=clock.observe(method,p,Date.now());
          if (method === 'thread/tokenUsage/updated') onFrame({ ...base, type: 'usage', usage: p.tokenUsage, turn_id:p.turnId, ...(sample && {sample}) });
          if (method === 'turn/diff/updated' && p.turnId) onFrame({ ...base, type: 'turn.diff', turn_id: p.turnId, diff: typeof p.diff === 'string' ? p.diff : '' });
          if (method === 'thread/settings/updated' && p.threadSettings) { const t = p.threadSettings; if (typeof t.model === 'string') this.threadModels.set(key, t.model); onFrame({ ...base, type: 'model', ...(t.collaborationMode?.mode && { plan_mode: t.collaborationMode.mode === 'plan' }), ...(typeof t.model === 'string' ? { model: t.model } : {}), ...(typeof t.effort === 'string' ? { effort: t.effort } : {}), ...(codexPermission(t.approvalPolicy, t.sandboxPolicy ?? t.sandbox) ? { permission: codexPermission(t.approvalPolicy, t.sandboxPolicy ?? t.sandbox) } : {}) }); }
          if (method === 'model/rerouted') { onFrame({ ...base, type: 'model', model: p.toModel }); notice('reroute:' + p.turnId, '模型切换', `${p.fromModel} → ${p.toModel}`, p.reason === 'highRiskCyberActivity' ? '因安全策略改用其他模型' : String(p.reason || '')); }
          if (method === 'item/commandExecution/terminalInteraction' && p.itemId) onFrame({ ...base, type:'item.updated',
            turn_id:p.turnId, item_id:p.itemId, set:{ process_id:p.processId, terminal_interaction:true } });
          if (method === 'item/fileChange/patchUpdated' && p.itemId) onFrame({ ...base, type: 'item.updated', turn_id: p.turnId, item_id: p.itemId, set: { changes: p.changes, input_text: changesText(p.changes) } });
          if (method === 'item/mcpToolCall/progress' && p.itemId && p.message) onFrame({ ...base, type: 'item.delta', turn_id: p.turnId, item_id: p.itemId, field: 'output', delta: p.message + '\n' });
          if (method === 'item/reasoning/summaryPartAdded' && p.summaryIndex > 0) onFrame({ ...base, type: 'item.delta', turn_id: p.turnId, item_id: p.itemId, field: 'text', delta: '\n' });
          if (method === 'warning' || method === 'guardianWarning') notice(`warning:${latestTurn}:${p.message}`, method === 'guardianWarning' ? '安全提醒' : '提醒', p.message || '');
          if (method === 'mcpServer/startupStatus/updated' && p.status === 'failed') notice('mcp:' + p.name, 'MCP 启动失败', p.name, p.error || '');
          if (method === 'error') notice('error:' + p.turnId, p.willRetry ? '正在重试' : '错误', p.error?.message || 'Codex 执行出错', p.error?.additionalDetails || '');
          if (method === 'turn/started' || method === 'turn/completed') {
            if (!ordinals.has(p.turn.id)) ordinals.set(p.turn.id, ++ordinal);
            const turn = codexTurn(p.turn, ordinals.get(p.turn.id)!);
            if (method === 'turn/started') this.activeTurns.set(key, p.turn.id);
            else if (this.activeTurns.get(key) === p.turn.id) this.activeTurns.delete(key);
            latestTurn = this.activeTurns.get(key) || p.turn.id;
            onFrame({ ...base, type: method === 'turn/started' ? 'turn.started' : 'turn.ended', turn });
          }
          if (method === 'item/started' || method === 'item/completed') {
            const started = method === 'item/started';
            if (p.item.type === 'contextCompaction') onFrame({ ...base, type:'agent', compacting:started });
            const pending = started && ['imageView','contextCompaction'].includes(p.item.type);
            onFrame({ ...base, type: started ? 'item.started' : 'item.ended', turn_id: p.turnId,
              item: codexItem(pending ? { ...p.item, status: 'inProgress' } : p.item) });
          }
          if (['item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'item/plan/delta'].includes(method)) onFrame({ ...base, type: 'item.delta', turn_id: p.turnId, item_id: p.itemId, field: method.includes('outputDelta') ? 'output' : 'text', delta: p.delta });
          if (message.id != null && codexInteractive.has(method)) {
            const id = String(message.id); this.approvals.set(this.approvalKey(device, session, id), { device, stream, id: message.id, method, params: p });
            onFrame({ ...base, type: 'interaction', status: 'pending', interaction_id: id, ...codexInteraction(method, p) });
          }
          if (method === 'serverRequest/resolved') { const id = String(p.requestId); this.approvals.delete(this.approvalKey(device, session, id)); onFrame({ ...base, type: 'interaction', status: 'resolved', interaction_id: id }); }
        };
        unsubscribe = stream.subscribe(handle);
        let readOnly = false;
        if (session) {
          // thread/start already subscribes this connection. Before the first
          // turn there is no persisted rollout for thread/resume to load.
          const fresh = this.freshThreads.get(key) === stream, started = this.startedSettings.get(key);
          if (fresh && (started?.model || started?.permission)) onFrame({ session_id: session, agent_id: 'main', type: 'model', model: started.model, ...(started.effort ? { effort: started.effort } : {}), ...(started.permission ? { permission: started.permission } : {}) });
          // A thread another Codex window is writing (VS Code, the ChatGPT app) refuses
          // thread/resume, but its history still reads; show it read-only and leave the
          // host's backoff alone, so one busy thread does not delay every other one.
          if (!fresh && !this.subscriptions) {
            const resumed = await this.resume(stream, session)
              .catch(error => { if (error instanceof Error && codexActiveWriter.test(error.message)) { readOnly = true; return {}; } throw error; });
            if (typeof resumed.model === 'string' || resumed.approvalPolicy) onFrame({ session_id: session, agent_id: 'main', type: 'model', model: resumed.model, ...(typeof resumed.reasoningEffort === 'string' ? { effort: resumed.reasoningEffort } : {}), ...(codexPermission(resumed.approvalPolicy, resumed.sandbox) ? { permission: codexPermission(resumed.approvalPolicy, resumed.sandbox) } : {}) });
            if (resumed.model || resumed.thread?.model) this.threadModels.set(key, resumed.model || resumed.thread.model);
          }
          // Recent turns can contain large image/tool payloads. Keep bootstrap
          // bounded; older turns remain available through the native cursor.
          const readPage = () => details?.recent(stream) ?? shrinking(limit => stream.rpc('thread/turns/list', { threadId: session, limit, sortDirection: 'desc', itemsView: 'full' }), 6)
            .catch(error => tooLarge(error) ? stream.rpc('thread/turns/list', { threadId: session, limit: 1, sortDirection: 'desc', itemsView: 'summary' }) : Promise.reject(error));
          const receiptKey = device + ':' + session, before = this.readStates.get(receiptKey);
          const [page, metadata] = await Promise.all([
            fresh ? { data: [], nextCursor: null } : readPage(),
            !fresh && this.subscriptions ? stream.rpc('thread/read', { threadId: session, includeTurns: false }).then(r => {
              if (!stopped && !stream.isClosed && r.readState && this.readStates.get(receiptKey) === before
                  && this.acceptReadState(receiptKey, r.readState)) {
                this.onReading?.(device, { type: 'read_state', session_id: session, unread: r.readState.firstUnread != null });
              }
              return r.thread;
            }).catch(() => undefined) : undefined,
          ]);
          if (stopped || stream.isClosed) { unsubscribe(); unclose?.(); return; }
          if (!fresh && this.subscriptions) this.rememberHistoryMode(key, metadata);
          const settings = metadata?.threadSettings ?? metadata;
          const permission = codexPermission(settings?.approvalPolicy, settings?.sandboxPolicy ?? settings?.sandbox);
          if (permission) reportSettings({ permission });
          const latest = page.data.find((turn: any) => typeof turn.model === 'string' && turn.model);
          const model = settings?.model || latest?.model || this.threadModels.get(key);
          if (typeof model === 'string' && model) {
            this.threadModels.set(key, model);
            reportSettings({ model, ...(settings?.collaborationMode?.mode && {plan_mode:settings.collaborationMode.mode === 'plan'}), effort: settings?.effort || settings?.reasoningEffort ||
              (latest?.model === model ? latest.reasoningEffort : undefined) });
          }
          const activity = stream.codexHome && this.activityFor(device);
          const external = async () => {
            const listed=this.rollouts.get(stream)?.get(session);
            const host=listed && (!metadata || listed.updatedAt>=metadata.updatedAt) ? listed : metadata;
            return activity && host?.status?.type==='notLoaded' ? activity.read(stream.codexHome!,host) : undefined;
          };
          const correctTail = (data:any[], turn?:string) => {
            const head = data[0];
            if (turn && head?.id === turn && head.status === 'interrupted' && head.completedAt == null)
              head.status = 'inProgress';
          };
          let progress = await external();
          if (stopped || stream.isClosed) return;
          correctTail(page.data,progress?.turn);
          const turns: Turn[] = page.data.slice().reverse().map(codexTurn);
          ordinal = turns.length - 1;
          ordinals.clear(); for (const turn of turns) ordinals.set(turn.turn_id, turn.ordinal);
          if (turns.length || fresh) {
            this.historyPages.delete(key);
            this.rememberPage(key, 0, page.nextCursor);
          }
          const active = this.syncActive(key, turns);
          latestTurn = turns.at(-1)?.turn_id;
          onFrame({ type: 'turns', provider: 'codex', session_id: session, agent_id: 'main', turns, has_more: !!page.nextCursor });
          if (this.subscriptions) {
            // Only reconnect a turn previously started here. An external turn
            // is followed through stored history without taking its writer.
            if (restoreActive && active && metadata?.status?.type === 'active') {
              const resumed = await this.resume(stream, session).catch(error => {
                if (error instanceof Error && codexActiveWriter.test(error.message)) return undefined;
                throw error;
              });
              if (stream.isClosed) return;
              if (resumed) {
                this.subscriptionsFor(device)?.created(stream, session, false);
                if (restoreActive && resumed.thread?.status?.type === 'active') this.subscriptionsFor(device)?.event(stream, 'turn/started', session);
              } else restoreActive = false;
              if (stopped) return;
            } else restoreActive = false;
            const paused = () => stopped || stream.isClosed || this.holdsThread(session, device);
            const enrich = (data: any[]) => details?.hydrate(stream, data, paused, turn => {
              const n = ordinals.get(turn.id);
              if (n == null || paused()) return;
              onFrame({ type: 'turns', provider: 'codex', session_id: session, agent_id: 'main',
                turns: [codexTurn(turn, n)], has_more: this.historyPages.get(key)?.has(0) ?? false, history_replay: false });
            });
            enrich(page.data);
            const reader = new CodexHistoryReader(metadata?.updatedAt ?? 0, paused, async () => {
              const current = await external();
              if (current && current.offset === progress?.offset && current.turn === progress.turn && current.turn === latestTurn && this.activeTurns.get(key) === current.turn)
                return null;
              const next = await readPage();
              correctTail(next.data,current?.turn);
              progress = current;
              return next;
            }, next => {
              if (!next) return true;
              const recent: Turn[] = next.data.slice().reverse().map((t: any) => {
                if (!ordinals.has(t.id)) ordinals.set(t.id, ++ordinal);
                return codexTurn(t, ordinals.get(t.id)!);
              });
              const live = this.syncActive(key, recent);
              latestTurn = recent.at(-1)?.turn_id;
              onFrame({ type: 'turns', provider: 'codex', session_id: session, agent_id: 'main', turns: recent, latest_page: true, has_more: this.historyPages.get(key)?.has(0) ?? false, history_replay: false });
              enrich(next.data);
              return !!live;
            }, () => this.externalViews.has(key));
            const readers = this.readers.get(key) ?? new Set<CodexHistoryReader>();
            readers.add(reader);
            this.readers.set(key, readers);
            stopReading = () => {
              reader.close();
              readers.delete(reader);
              if (!readers.size && this.readers.get(key) === readers) this.readers.delete(key);
            };
            if (active || progress || metadata?.status?.type === 'active') reader.refresh(0, true);
            else reader.idle();
          } else void stream.rpc('thread/goal/get', { threadId: session }).then(result => { if (!stopped) onFrame({ type: 'goal', session_id: session, goal: result.goal }); }).catch(() => {});
          loading = false;
          replayCodexEvents(turns, queued, handle);
        }
        if (session && !this.subscriptions) {
          this.readOnly.set(session, readOnly);
          if (readOnly) onFrame({ session_id: session, agent_id: 'main', type: 'read_only', reason: codexActiveWriterStatus });
        }
        attempts = 0; this.gates.success(device); onStatus('已连接');
      } catch (error) { if (stopped) return; this.io.trace?.('connection', { device, phase: 'watch-failed', message: error instanceof Error ? error.message : 'Codex 连接失败' }); onStatus(error instanceof Error ? error.message : 'Codex 连接失败'); connecting = false; schedule(error); }
      finally { connecting = false; }
    };
    void connect();
    return () => { stopped = true; if (session && this.settingsWatchers.get(key) === reportSettings) this.settingsWatchers.delete(key); clearTimeout(timer); stopReading?.(); unpark?.(); unsubscribe?.(); unclose?.(); };
  }
}

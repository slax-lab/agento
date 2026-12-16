import type { SendOptions } from './agent';

// Only these operations cross the session boundary. The host supplies device,
// workspace and thread identity. The UI cannot supply an HTTP path or RPC name.
export interface NativeRequest {
  op: string;
  id?: string;
  text?: string;
  ids?: string[];
  cursor?: string;
  turn?: number;
  path?: string;
  phase?: 'start' | 'end';
  timeout?: number;
  options?: SendOptions;
}
export type QueueEntry = { id: string; text: string; requestId?: string; editable: boolean };
type Call = (method: string, args: any) => Promise<any>;
type Request = (path: string, body?: unknown) => Promise<any>;

function nonempty(s?: string, max = 160000) {
  if (typeof s !== 'string' || !s.trim() || s.length > max || s.includes('\0')) throw Error('请求参数无效');
  return s;
}
function label(input: any[]) {
  return (Array.isArray(input) ? input : [])
    .map((p) => p.text || p.name || (p.type === 'image' ? '[图片]' : '[附件]'))
    .join('\n')
    .split('<agent_connect_media>')[0]
    .trim();
}
export function kimiProfile(api: any, path = '/api/v1/sessions/{session_id}/profile') {
  const op = api.paths?.[path]?.post;
  const resolve = (schema: any) =>
    schema?.$ref ? api.components?.schemas?.[schema.$ref.split('/').pop()] : schema;
  const body = resolve(op?.requestBody?.content?.['application/json']?.schema);
  return resolve(body?.properties?.agent_config)?.properties ?? {};
}
const routes: Record<string, [string, string]> = {
  queue: ['/prompts', 'get'],
  promote: ['/prompts:steer', 'post'],
  remove: ['/prompts/{tail}', 'post'],
  wait: [':wait', 'post'],
  continue: [':continue', 'post'],
  reload: [':reload', 'post'],
  context: ['/context/summary', 'get'],
  items: ['/context/items', 'get'],
  changes: ['/file-history/changes', 'get'],
  file: ['/file-history/content', 'get'],
  retryWorktree: ['/worktree:retry', 'post'],
  cancelWorktree: ['/worktree:cancel', 'post'],
  recreateWorktree: ['/worktree:recreate', 'post'],
  useLocal: ['/worktree:use_local', 'post'],
};
export function kimiActions(api: any) {
  const keys = Object.entries(routes)
    .filter(([, [path, method]]) => api.paths?.['/api/v1/sessions/{session_id}' + path]?.[method])
    .map(([key]) => key);
  for (const [key, path, method] of [
    ['plugins', 'plugins', 'get'],
    ['search', 'search', 'post'],
    ['oauth', 'mcp/auth:begin', 'post'],
    ['authComplete', 'mcp/auth:complete', 'post'],
    ['authCancel', 'mcp/auth:cancel', 'post'],
  ])
    if (api.paths?.['/api/v1/' + path]?.[method]) keys.push(key);
  if (Object.keys(kimiProfile(api)).length) keys.push('configure');
  return keys;
}
export function profileChange(options: SendOptions) {
  return {
    ...(options.permission && { permission_mode: options.permission }),
    ...(options.plan != null && { plan_mode: options.plan }),
    ...(options.swarm != null && { swarm_mode: options.swarm }),
    ...(options.tower != null && { tower_mode: options.tower }),
    ...(options.goal && { goal_objective: options.goal }),
  };
}
export async function kimiNative(api: any, call: Request, session: string, p: NativeRequest) {
  const prefix = '/api/v1/sessions/' + encodeURIComponent(session);
  const profile = kimiProfile(api);
  if (p.op === 'configure' || ['pauseGoal', 'resumeGoal', 'clearGoal'].includes(p.op)) {
    const config =
      p.op === 'configure'
        ? profileChange(p.options || {})
        : { goal_control: p.op === 'pauseGoal' ? 'pause' : p.op === 'resumeGoal' ? 'resume' : 'cancel' };
    if (!Object.keys(config).length || Object.keys(config).some((k) => !profile[k]))
      throw Error('当前 Kimi 设备未提供此设置');
    const response = await call(prefix + '/profile', { agent_config: config });
    if (response?.session?.id !== session) throw Error('会话状态已改变，请刷新');
    return response.agent;
  }
  if (p.op === 'recovery') {
    if (!kimiActions(api).includes('continue')) return {};
    const state = await kimiNativeWait(api, call, prefix);
    if (
      state.session?.id !== session ||
      state.session.activity !== 'idle' ||
      state.pending_interactions?.length ||
      state.session.archived
    )
      return {};
    const last = (await call(prefix + '/agents/main/turns?page_size=1')).turns?.[0];
    if (
      !last ||
      !last.items?.some(
        (i: any) => i.type === 'user_message' && (i.item_id === p.id || i.prompt_ids?.includes(p.id)),
      ) ||
      last.end_reason === 'user_cancelled' ||
      !['failed', 'interrupted'].includes(last.outcome) ||
      last.status !== 'ended'
    )
      return {};
    const q = await call(prefix + '/prompts');
    return q.active || q.queued?.length ? {} : { turn: last.turn_id };
  }
  if (!kimiActions(api).includes(p.op)) throw Error('当前 Kimi 设备未提供这项能力');
  const route = prefix + (routes[p.op]?.[0] || '');
  switch (p.op) {
    case 'queue': {
      const result = await call(route);
      return {
        rows: (result.queued || []).map((r: any) => ({
          id: r.prompt_id,
          requestId: r.prompt_id,
          text: label(r.content),
          editable: false,
        })),
      };
    }
    case 'promote':
      return call(route, { prompt_ids: [nonempty(p.id, 512)] });
    case 'remove': {
      const result = await call(
        prefix + '/prompts/' + encodeURIComponent(nonempty(p.id, 512)) + ':abort',
        {},
      );
      if (!result.aborted) throw Error('排队消息已变化');
      return result;
    }
    case 'wait':
      return call(route, { timeout_ms: Math.min(15000, Math.max(0, p.timeout || 0)) });
    case 'continue': {
      const state = await kimiNativeWait(api, call, prefix);
      const latest = (await call(prefix + '/agents/main/turns?page_size=1')).turns?.[0];
      const queue = await call(prefix + '/prompts');
      if (
        !p.id ||
        latest?.turn_id !== p.id ||
        latest.status !== 'ended' ||
        queue.active ||
        queue.queued?.length
      )
        throw Error('任务或排队消息已变化');
      if (
        state.session?.id !== session ||
        state.session.activity === 'turn' ||
        state.pending_interactions?.length ||
        !['failed', 'interrupted'].includes(state.last_turn_outcome ?? state.session.last_turn_outcome)
      )
        throw Error('任务已变化或无法继续');
      return call(route, {});
    }
    case 'context':
      return call(route);
    case 'items': {
      const offset = Math.max(0, Number(p.cursor) || 0);
      const result = await call(route + '?limit=30&offset=' + offset);
      return {
        rows: (result.items || []).map((r: any) => ({
          id: r.item_id || r.id,
          role: r.role,
          tokens: r.tokens ?? r.token_count,
          type: r.segment,
          name: r.name,
          preview: r.segment === 'thinking' ? undefined : r.preview?.slice(0, 360),
        })),
        tools: offset === 0 ? (result.tools || []).map((r: any) => ({ name: r.name, tokens: r.tokens })) : [],
        summary: result.summary,
        cursor: result.has_more ? String(offset + 30) : undefined,
      };
    }
    case 'changes':
    case 'file': {
      if (!Number.isSafeInteger(p.turn) || p.turn! < 0) throw Error('请选择有记录的轮次');
      const query = '?turn_number=' + p.turn;
      const changes = await call(prefix + '/file-history/changes' + query);
      if (p.op === 'changes') return changes;
      const path = nonempty(p.path, 4096);
      if (!changes.changes?.some((c: any) => c.path === path)) throw Error('此文件不属于该轮会话');
      return call(
        route +
          query +
          '&path=' +
          encodeURIComponent(path) +
          '&phase=' +
          (p.phase === 'start' ? 'start' : 'end'),
      );
    }
    case 'search':
      return call('/api/v1/search', {
        query: nonempty(p.text, 512),
        page_size: 20,
        ...(p.cursor && { page_token: p.cursor }),
      });
    case 'plugins':
      return call('/api/v1/plugins');
    case 'oauth':
      return call('/api/v1/mcp/auth:begin', { source: 'global', name: nonempty(p.id, 256) });
    case 'authComplete':
    case 'authCancel':
      return call('/api/v1/mcp/auth:' + (p.op === 'authComplete' ? 'complete' : 'cancel'), {
        flow_id: nonempty(p.id, 512),
        ...(p.op === 'authComplete' && { timeout_ms: 10000 }),
      });
    case 'reload':
    case 'retryWorktree':
    case 'cancelWorktree':
    case 'recreateWorktree':
    case 'useLocal':
      return call(route, {});
    default:
      throw Error('主机不支持此操作');
  }
}
function kimiNativeWait(api: any, call: Request, prefix: string) {
  if (!kimiActions(api).includes('wait')) throw Error('无法核实会话状态');
  return call(prefix + ':wait', { timeout_ms: 0 });
}

export async function codexNative(call: Call, threadId: string, cwd: string, p: NativeRequest) {
  const scope = { threadId };
  const page = { threadId, limit: 50, ...(p.cursor && { cursor: nonempty(p.cursor, 4096) }) };
  const queued = () => ({ threadId, queuedSubmissionId: nonempty(p.id, 512) });
  const input = () => [{ type: 'text', text: nonempty(p.text), text_elements: [] }];
  switch (p.op) {
    case 'recovery': {
      const last = (
        await call('thread/turns/list', { ...scope, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' })
      ).data?.[0];
      // Codex does not distinguish every manual interrupt from a lost writer.
      // Only a failed turn can be proposed after a host restart.
      if (!last || last.id !== p.id || last.status !== 'failed') return {};
      return (await call('thread/queue/list', { ...scope, limit: 1 })).data?.length === 0
        ? { turn: last.id }
        : {};
    }
    case 'discover': {
      const probes = [
        ['timeline', 'thread/timeline/list'],
        ['realtime', 'thread/realtime/list'],
        ['voices', 'thread/realtime/listVoices'],
        ['attachments', 'thread/attachment/list'],
        ['occurrences', 'thread/searchOccurrences'],
        ['plugins', 'plugin/list'],
        ['queue', 'thread/queue/list'],
      ];
      const available = await Promise.allSettled(
        probes.map(([op, method]) =>
          call(
            method,
            op === 'voices'
              ? {}
              : op === 'plugins'
                ? { cwds: [cwd] }
                : { ...scope, limit: 1, ...(op === 'occurrences' && { searchTerm: 'agent' }) },
          ),
        ),
      );
      const actions = probes.filter((_, i) => available[i].status === 'fulfilled').map(([op]) => op);
      if (actions.includes('occurrences')) actions.push('search');
      return { actions };
    }
    case 'queue': {
      const result = await call('thread/queue/list', page);
      return {
        rows: result.data.map((r: any) => ({
          id: r.id,
          requestId: r.clientUserMessageId,
          text: label(r.input),
          editable:
            r.input.length === 1 &&
            r.input[0].type === 'text' &&
            !r.input[0].text_elements?.length &&
            !r.input[0].text.includes('<agent_connect_'),
        })),
        cursor: result.nextCursor,
      };
    }
    case 'enqueue':
      return call('thread/queue/add', { threadId, input: input(), clientUserMessageId: nonempty(p.id, 256) });
    case 'remove': {
      const result = await call('thread/queue/delete', queued());
      if (!result.deleted) throw Error('排队消息已变化');
      return result;
    }
    case 'edit':
      return call('thread/queue/update', { ...queued(), input: input() });
    case 'start':
      return call('thread/queue/start', queued());
    case 'reorder':
      return call('thread/queue/reorder', {
        threadId,
        queuedSubmissionIds: p.ids?.map((id) => nonempty(id, 512)),
      });
    case 'getGoal':
      return (await call('thread/goal/get', scope)).goal;
    case 'setGoal':
      return (await call('thread/goal/set', { ...scope, objective: nonempty(p.text, 12000), origin: 'user' }))
        .goal;
    case 'clearGoal':
      return call('thread/goal/clear', { ...scope, origin: 'user' });
    case 'pauseGoal':
    case 'resumeGoal':
    case 'completeGoal':
      return (
        await call('thread/goal/set', {
          ...scope,
          status: p.op === 'pauseGoal' ? 'paused' : p.op === 'resumeGoal' ? 'active' : 'complete',
          origin: 'user',
        })
      ).goal;
    case 'search':
      return call('thread/search', {
        searchTerm: nonempty(p.text, 512),
        limit: 20,
        ...(p.cursor && { cursor: p.cursor }),
      });
    case 'occurrences':
      return call('thread/searchOccurrences', { ...page, searchTerm: nonempty(p.text, 512) });
    case 'timeline':
      return call('thread/timeline/list', page);
    case 'attachments':
      return call('thread/attachment/list', page);
    case 'plugins':
      return call('plugin/list', { cwds: [cwd] });
    case 'oauth':
      return call('mcpServer/oauth/login', { threadId, name: nonempty(p.id, 256) });
    case 'voices':
      return call('thread/realtime/listVoices', {});
    case 'realtime':
      return call('thread/realtime/list', page);
    case 'approvedPlan':
      return call('thread/prepareApprovedPlan', { threadId, markdown: nonempty(p.text) });
    default:
      throw Error('主机不支持此操作');
  }
}

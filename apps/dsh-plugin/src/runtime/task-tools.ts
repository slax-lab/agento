// Only the active message can submit one operation. Its owner, board, permissions
// and source are resolved by toagent, never supplied by the model or a peer.
export const taskTool = {
  name: 'toagent_task',
  description:
    'Submit one explicit Feishu request to the owner’s Kanban inbox. Use the current Agento message UUID as requestId. For create_task/create_todo provide title, description and optional newline-separated checks. For assign/execute/check/uncheck give numeric taskId without K-; item is 1-based. Specify kind for code work. Submission is provisional until the board replies.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['requestId', 'action'],
    properties: {
      requestId: { type: 'string' },
      action: {
        type: 'string',
        enum: ['create_task', 'create_todo', 'assign', 'execute', 'check', 'uncheck'],
      },
      kind: { type: 'string', enum: ['general', 'review', 'run_code', 'change', 'pull_request'] },
      taskId: { type: 'string' },
      item: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      checks: { type: 'string' },
    },
  },
};
type Args = Record<string, string>;
type Grant = {
  message: string;
  peer: string;
  rights: string[];
  call?: Args;
  timer: ReturnType<typeof setTimeout>;
};
export class TaskTools {
  private grants = new Map<string, Grant>();
  begin(key: string, message: string, peer: string, rights: string[]) {
    if (!Array.isArray(rights) || !message || this.grants.has(key))
      throw Error('当前会话已提交任务请求或参数无效');
    // Outlive the longest shared request (one hour) so a late finish still settles.
    const timer = setTimeout(() => this.grants.delete(key), 3610000);
    timer.unref();
    this.grants.set(key, { message, peer, rights, timer });
  }
  submit(key: string, args: Args, peer?: string) {
    const grant = this.grants.get(key);
    if (
      !grant ||
      (peer !== undefined && grant.peer !== peer) ||
      !args ||
      grant.message !== args.requestId ||
      grant.call
    )
      throw Error('仅限当前飞书消息调用一次');
    const props = taskTool.inputSchema.properties;
    if (
      !props.action.enum.includes(args.action) ||
      (args.kind !== undefined && !props.kind.enum.includes(args.kind)) ||
      Object.entries(args).some(
        ([k, v]) => !Object.hasOwn(props, k) || typeof v !== 'string' || v.length > 12000,
      )
    )
      throw Error('无效的任务参数');
    const grantName = args.action.startsWith('create_')
      ? 'create'
      : args.action === 'uncheck'
        ? 'check'
        : args.action;
    if (!grant.rights.includes(grantName)) throw Error('当前飞书成员没有此权限');
    if (
      grantName === 'create'
        ? !args.title?.trim() ||
          args.title.length > 180 ||
          args.checks?.split('\n').some((x) => x.length > 120)
        : !/^[1-9]\d{0,9}$/.test(args.taskId) || (grantName === 'check' && !/^[1-9]\d?$/.test(args.item))
    )
      throw Error('请核对任务标题、任务编号或检查项');
    grant.call = { ...args };
    return { pending: true, message: '操作已提交，最终结果由看板直接回复。请勿重复执行。' };
  }
  finish(key: string, message: string, peer = '') {
    const g = this.grants.get(key);
    if (!g || g.peer !== peer || g.message !== message) throw Error('任务请求已过期或来源不符');
    clearTimeout(g.timer);
    this.grants.delete(key);
    return g.call ?? null;
  }
}

const { properties } = taskTool.inputSchema;
export const openCodeTaskFormat = {
  type: 'json_schema',
  schema: {
    ...taskTool.inputSchema,
    properties: {
      ...properties,
      action: { type: 'string', enum: [...properties.action.enum, 'answer'] },
      answer: { type: 'string' },
    },
  },
};
// Only OpenCode's validated assistant result, never message text or a model-supplied tool name.
export function structuredTask(turn: import('@agento/core/kimi').Turn | undefined, message: string) {
  if (
    turn?.status !== 'ended' ||
    turn.error ||
    (turn.outcome && turn.outcome !== 'completed') ||
    !turn.items.some((i) => i.type === 'user_message' && i.text?.startsWith('[Agento ' + message + ']'))
  )
    return;
  const results = turn.items.filter(
    (i) =>
      i.type === 'tool_call' &&
      i.name === 'StructuredOutput' &&
      i.item_id?.endsWith(':structured') &&
      i.outcome === 'completed',
  );
  if (results.length !== 1) return;
  const args = results[0].input as Args | undefined;
  if (args?.requestId === message && args.action !== 'answer') return args;
}

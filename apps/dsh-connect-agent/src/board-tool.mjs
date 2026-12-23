import { labels, stages } from './stages.mjs';
import { linkedTask } from './links.mjs';

// One tool for every Agent the owner runs. The host resolves the calling
// conversation; the model never names it. Stage changes stay with the owner.
export const boardTool = {
  name: 'toagent_board',
  description:
    'Manage the owner’s Kanban board from this conversation. action=list shows tasks linked to this conversation (or search). action=create adds a task linked to this conversation; set feishuTask to "new" to also create a Feishu task assigned to the owner, or to an existing Feishu task link or GUID to link it. action=link links task id to this conversation (and optionally feishuTask). action=update edits title or description; only pass stage when the user explicitly asks in this conversation, never because work finished. action=draft saves a reply draft on task id for the owner to review and send. Pass cwd (your working directory) so the host can identify this conversation.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: ['list', 'create', 'link', 'update', 'draft'] },
      id: { type: 'string', description: 'Task number such as K-12' },
      title: { type: 'string' },
      description: { type: 'string' },
      stage: { type: 'string', enum: stages },
      feishuTask: { type: 'string', description: '"new", or an existing Feishu task link or GUID' },
      text: { type: 'string', description: 'Reply draft for action=draft' },
      search: { type: 'string' },
      cwd: { type: 'string', description: 'Your current working directory' },
    },
  },
};

const number = (id) => {
  const m = /^\s*[Kk]?-?(\d{1,10})\s*$/.exec(String(id ?? ''));
  if (!m) throw Error('请传入任务编号，例如 K-12');
  return Number(m[1]);
};
export const linkedTo = (c, sid) =>
  [c.target?.sessionId, c.run?.sessionId, c.chatId, c.watch?.sessionId].includes(sid);

export function summary(c) {
  const task = linkedTask(c);
  return {
    id: 'K-' + c.id,
    title: c.title,
    stage: labels[stages.indexOf(c.stage)],
    ...(c.description && { description: c.description.slice(0, 600) }),
    ...(c.target?.sessionId && { conversation: c.target.title || c.target.sessionId }),
    ...(task && { feishuTask: task.url || task.guid }),
    ...(c.source?.kind && { source: c.source.name || c.source.kind }),
    ...(c.agentReply && { replyDraft: c.agentReply.text.slice(0, 600) }),
  };
}

function sharedSession(b, sid) {
  return (
    b.q('SELECT 1 FROM shared_chats WHERE session=? UNION SELECT 1 FROM shared_checkouts WHERE session=?', sid, sid)
      .length > 0 ||
    b.q("SELECT 1 FROM settings WHERE key GLOB 'shared/*' AND json_extract(body,'$.sessionId')=?", sid).length > 0
  );
}
const guidOf = (value) => {
  const v = String(value).trim();
  const m = /[?&]guid=([\w-]{8,64})/.exec(v) || /^([\w-]{8,64})$/.exec(v);
  if (!m) throw Error('请传入飞书任务链接或 GUID，或 "new"');
  return m[1];
};

// caller: { sessionId, deviceId, cwd, label, title } of the conversation that
// invoked the tool. linkTask links an existing Feishu task with the owner's inbox.
export async function runBoardTool(b, args, caller, { linkTask } = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('参数无效');
  for (const [k, v] of Object.entries(args))
    if (!Object.hasOwn(boardTool.inputSchema.properties, k) || typeof v !== 'string' || v.length > 12000)
      throw Error('参数无效：' + k);
  if (caller?.sessionId && sharedSession(b, caller.sessionId))
    throw Error('共享 Agent 的对话不能操作负责人的看板，请使用 toagent_task');
  const target = caller?.sessionId && {
    sessionId: caller.sessionId,
    deviceId: caller.deviceId || '',
    cwd: caller.cwd || '',
    label: caller.label || (caller.deviceId ? 'Agent' : 'DSH · 本机'),
    title: (caller.title || '当前对话').slice(0, 180),
  };
  const { action } = args;
  if (action === 'list') {
    const q = args.search?.trim().toLowerCase();
    const cards = b
      .list()
      .filter((c) =>
        q
          ? [c.title, c.description, 'K-' + c.id].join(' ').toLowerCase().includes(q)
          : target && linkedTo(c, target.sessionId),
      )
      .slice(0, 20);
    return { tasks: cards.map(summary), ...(!q && !target && { note: '未识别当前对话，请传 search 搜索' }) };
  }
  if (action === 'create') {
    if (args.stage && !['inbox', 'todo'].includes(args.stage)) throw Error('新任务只能放在收件箱或待办');
    const id = b.edit(
      {
        title: args.title,
        description: args.description || '',
        stage: args.stage || 'todo',
        ...(args.feishuTask === 'new' && { createFeishu: true }),
      },
      target || undefined,
    );
    b.note(id, 'Agent 通过 toagent_board 创建' + (target ? '并关联对话' : ''));
    if (args.feishuTask && args.feishuTask !== 'new') await link(b, id, args.feishuTask, linkTask);
    return { task: summary(b.card(id)), ...(args.feishuTask === 'new' && { feishu: '正在创建飞书任务' }) };
  }
  const id = number(args.id);
  const c = b.card(id);
  if (action === 'link') {
    if (!target && !args.feishuTask) throw Error('未识别当前对话，请传 cwd');
    if (target && !linkedTo(c, target.sessionId)) {
      if (c.run?.live) throw Error('任务正在执行，请先停止跟踪');
      b.edit({ ...c }, target);
      b.note(id, 'Agent 关联到对话 · ' + target.title);
    }
    if (args.feishuTask === 'new') b.edit({ ...b.card(id), createFeishu: true });
    else if (args.feishuTask) await link(b, id, args.feishuTask, linkTask);
    return { task: summary(b.card(id)) };
  }
  if (action === 'update') {
    if (args.stage && !stages.includes(args.stage)) throw Error('未知阶段');
    if (args.stage && c.run?.live) throw Error('任务正在执行，阶段由负责人调整');
    b.edit({
      ...c,
      ...(args.title !== undefined && { title: args.title }),
      ...(args.description !== undefined && { description: args.description }),
      stage: args.stage || c.stage,
    });
    return { task: summary(b.card(id)) };
  }
  if (action === 'draft') {
    const text = args.text?.trim();
    if (!text) throw Error('请传入回复草稿 text');
    b.tx(() => {
      const fresh = b.card(id);
      fresh.agentReply = { text: text.slice(0, 12000), at: Date.now(), session: target?.sessionId };
      b.save(fresh, 'Agent 写入回复草稿');
    });
    return { task: summary(b.card(id)), note: '草稿已保存，由负责人确认后发送' };
  }
  throw Error('未知操作');
}

async function link(b, id, value, linkTask) {
  if (!linkTask) throw Error('请先开启个人收件箱的飞书任务同步');
  await linkTask({ id, guid: guidOf(value) });
}

// DSH runs the tool in its own process. The caller is the running Agent.
export function registerBoardTool(ctx, command) {
  ctx.inject(['tools', 'agents'], (scope) => {
    scope.tools.register({
      name: boardTool.name,
      host: 'independent',
      description: boardTool.description,
      parameters: boardTool.inputSchema,
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute(args, { agent, signal }) {
        if (!agent || scope.agents.get(agent.id) !== agent || agent.session.header.origin === 'subagent' || signal.aborted)
          throw Error('请在 DSH 主对话中使用');
        const header = agent.session.header;
        const caller = { sessionId: agent.id, deviceId: '', cwd: header.cwd || args.cwd || '', label: 'DSH · 本机' };
        return JSON.stringify(await command({ action: 'boardTool', args, caller }));
      },
    });
  });
}

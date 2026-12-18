import { enabled } from './enhancements.mjs';
import { randomUUID } from 'node:crypto';

const changed = '会话已变化，请重新选择要撤回的消息';
const busy = '请等待当前任务结束并处理排队消息后再撤回';
const human = e => e.type === 'user/message' && e.data.source?.kind === 'user';

// A user prompt can enter the inbox during an earlier turn. Never include
// any part of the selected turn, or replay inherited work in its replacement.
export function nativeTurns(events) {
  const turns = [];
  let start, boundary = -1, current;
  for (const event of events) {
    if (event.type === 'turn/start') {
      start = event;
      current = undefined;
    } else if (event.type === 'turn/end') {
      start = undefined;
      boundary = event.seq;
    } else if (!start) {
      if (boundary >= 0 && boundary === event.seq - 1 && event.type !== 'agent/inbox/spliced' && event.type !== 'user/message')
        boundary = event.seq;
    } else if (human(event) && !current) {
      const { id, content } = event.data;
      current = { id, messageId: id, type: 'user_message', opener: true, done: true,
        number: start.data.turn, turn: start.seq, seq: start.seq, boundary,
        text: content.filter(p => p.type === 'text').map(p => p.text).join('\n'),
        attachments: content.some(p => p.type !== 'text') };
      turns.push(current);
    }
  }
  return { turns, running: !!start };
}

function assertIdle(ctx, id) {
  if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) throw Error('请先取消归档再撤回');
  const agent = ctx.agents.get(id);
  if (agent && (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length)) throw Error(busy);
  return agent;
}

async function replacement(ctx, source, boundary, workspace, selection) {
  const { sessionController: controller } = ctx;
  const preset = source.projections?.values.agentPreset ?? source.header.agentPreset;
  if (boundary < 0) {
    // DSH accepts exactly one location. An attached session also carries
    // its resolved cwd after reload, but its workspace owns the new draft.
    const location = workspace ? { workspaceId: workspace.id } : { cwd: source.header.cwd };
    const created = await controller.create({ ...location, agentPreset: preset });
    return created.sessionId;
  }
  // Use the same preset setup as a native session, including model switching.
  const composition = await controller.agents.composeAgent(preset);
  const id = 'session-' + randomUUID();
  const data = await source.data.fork(id, { at: boundary, meta: {
    origin: 'rewind', parentSession: source.header.id, agentPreset: composition.agentPreset,
  } });
  await ctx.agents.createFromData(data, {
    mode: 'create', agentOptions: selection ?? ctx.agentDefaultModel.currentSelection(),
    setup(agentCtx, agent) {
      agent.inbox.clear();
      return composition.setup(agentCtx, agent);
    },
  });
  try {
    await workspace?.attachSession(id);
  } catch {
    await ctx.workspaceRegistry.archiveSession(id).catch(() => {});
    throw Error('无法将新会话加入原工作区，原会话已保留');
  }
  return id;
}

export async function nativeRewind(source, input) {
  const { ctx, rewinding, localIds } = source;
  const { action, sessionId: id, messageId } = input;
  if (typeof id !== 'string' || !localIds.has(id) || id.startsWith('agent-connect-')) throw Error('请先打开 DSH 主会话');
  if (rewinding.has(id)) throw Error('正在撤回消息，请稍后再试');
  const apply = action === 'rollback';
  if (action !== 'transcript' && (typeof messageId !== 'string' || !messageId)) throw Error('无效的消息');
  if (apply && (input.confirm !== id || !input.revision)) throw Error('请先确认撤回范围');
  const query = ctx.get('sessionQuery');
  if (!query?.observeSession || !ctx.sessionController.agents?.composeAgent)
    throw Error('当前 DSH 版本未提供撤回所需的会话接口');
  if (apply) rewinding.add(id);
  try {
    const snapshot = await query.observeSession(id);
    try {
      if (snapshot.header.id !== id || ['side', 'subagent'].includes(snapshot.header.origin)) throw Error('仅支持 DSH 主会话');
      if (!snapshot.data?.readEvents || !snapshot.data.fork) throw Error('当前 DSH 版本不支持会话回退');
      const events = await snapshot.data.readEvents(0, snapshot.cursor + 1);
      const { turns, running } = nativeTurns(events);
      if (action === 'transcript') return { items: turns.map(({ boundary, ...item }) => item) };
      const agent = assertIdle(ctx, id);
      const values = snapshot.projections?.values;
      if (running || values?.inbox?.['next-turn']?.length || values?.inbox?.['next-step']?.length) throw Error(busy);
      const index = turns.findIndex(t => t.id === messageId);
      if (index < 0) throw Error('请选择一轮对话的第一条提问，追加消息不能单独撤回');
      const { boundary, text, attachments } = turns[index];
      const revision = JSON.stringify([id, messageId, boundary, snapshot.cursor]);
      if (action === 'rewindPreview') return { native: true, text, attachments, count: turns.length - index, revision };
      if (!apply || input.revision !== revision) throw Error(changed);
      const registry = ctx.workspaceRegistry;
      const workspaces = registry.list();
      let workspace = workspaces.find(w => w.sessionIds.includes(id));
      if (!workspace && snapshot.header.parentSession) {
        const { ancestors } = await query.traceSession(id);
        for (const { header } of ancestors) {
          workspace = workspaces.find(w => w.sessionIds.includes(header.id));
          if (workspace) break;
        }
      }
      const pinned = registry.pinnedSessionIds.includes(id);
      const selection = agent?.model.current() ?? values?.modelSelection?.next;
      const check = () => {
        const live = assertIdle(ctx, id);
        if ((agent && !live) || (live && live.session.seq !== snapshot.cursor + 1)) throw Error(changed);
      };
      check();
      const childId = await replacement(ctx, snapshot, boundary, workspace, selection);
      let childSeq;
      try {
        const child = ctx.agents.get(childId);
        if (!child) throw Error('新会话尚未就绪');
        if (selection) child.model.select(selection);
        childSeq = child.session.seq;
        if (values?.title) {
          const renamed = await ctx.sessionController.rename({ sessionId: childId, title: values.title });
          if (renamed.seq === childSeq) childSeq++;
        }
        if (child.session.seq !== childSeq) throw Error(changed);
        check();
        await registry.archiveSession(id);
      } catch (e) {
        // Do not archive a replacement another window has started using.
        if (!registry.archivedSessionIds.includes(id)) {
          const child = ctx.agents.get(childId);
          if (child?.status === 'idle' && child.session.seq === childSeq && !child.inbox.nextTurn.length && !child.inbox.nextStep.length)
            await registry.archiveSession(childId).catch(() => {});
          throw Error('撤回未完成，原会话已保留。' + e.message);
        }
      }
      const warnings = [];
      const folder = enabled(source.preferences?.state, 'folders') && source.preferences?.state?.folders?.find(f => f.members.includes(id));
      if (folder) {
        try {
          await source.preferences.edit({ action: 'move', id: folder.id, sessionId: childId });
          source.invalidateGroups();
        } catch { warnings.push('移入文件夹'); }
      }
      if (pinned) {
        try { await registry.pinSession(childId); }
        catch { warnings.push('置顶新会话'); }
      }
      if (warnings.length) return { childId, warning: '已撤回，请重新' + warnings.join('并') };
      return { childId };
    } finally { snapshot[Symbol.dispose](); }
  } finally { if (apply) rewinding.delete(id); }
}

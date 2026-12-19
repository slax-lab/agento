import { validate, claim } from './automation.mjs';
import { randomUUID } from 'node:crypto';
import { assignmentText } from './task-context.mjs';
import { clean } from './store.mjs';
import { destinations, resolveTarget } from './recommend.mjs';
export const workspaces = (ctx) => ctx.workspaceRegistry.list().map((w) => ({ id: w.id, path: w.path }));
export async function catalog(ctx) {
  const presets = ((await ctx.get('agentPresets')?.list()) || []).filter((x) => !x.broken);
  const providers = ctx.llm.listProviders();
  const models = (await Promise.all(providers.map((p) => ctx.llm.listModels(p.id).catch(() => []))))
    .flat()
    .map(({ id, name, provider }) => ({ id, name, provider }));
  const preferred = ctx.agentDefaultModel.currentSelection();
  const selected = (m) => Number(m.provider === preferred.provider && m.id === preferred.model);
  models.sort((a, b) => selected(b) - selected(a));
  return {
    models,
    presets: presets.map(({ id, name }) => ({ id, name: typeof name === 'string' ? name : id })),
    projects: workspaces(ctx),
    remote: !!ctx.get('agentConnect'),
    nativeRoots: !!ctx.get('agentConnect')?.nativeRoots?.supported(),
    multiProject: !!ctx.get('agentConnect')?.sharedAgent?.multiProject,
  };
}
export async function launch(ctx, b, v, automaticSignal) {
  const supplement = v.supplement?.trim() ? clean(v.supplement, 6000) : '';
  const existing = v.sessionId;
  let selection = v;
  if (existing) {
    const card = b.card(v.id, v.rev);
    if (card.target?.sessionId !== existing) throw Error('请先关联此对话');
    selection = resolveTarget(await destinations(ctx, b), card.target);
  }
  const { deviceId, cwd, workspaceId, model, provider, preset } = selection;
  const projects =
    !existing && selection.additionalDirs?.length ? { additionalDirs: selection.additionalDirs } : {};
  if (projects.additionalDirs && !ctx.get('agentConnect')?.sharedAgent?.multiProject)
    throw Error('请更新 Agento 连接以使用多项目工作区');
  const controller = ctx.sessionController;
  if (!existing && deviceId) {
    if (!ctx.get('agentConnect') || !clean(cwd, 4096).startsWith('/'))
      throw Error('请选择在线设备与远程项目');
  } else if (!existing) {
    if (projects.additionalDirs && !ctx.get('agentConnect')?.nativeRoots?.supported())
      throw Error('请更新 Agento 连接以使用 DSH 多项目工作区');
    if (!ctx.workspaceRegistry.get(workspaceId)) throw Error('请选择本机工作区');
    if (model) {
      if (!(await ctx.llm.isModelInCatalog(provider, model))) throw Error('该模型不可用');
      await ctx.llm.resolveCallConfig({ provider, model });
    }
  }
  const key = randomUUID();
  const c = b.tx(() => {
    const c = b.card(v.id, v.rev);
    if (c.run?.live || c.stage === 'done') throw Error('请先结束当前运行或重新打开任务');
    if (
      existing &&
      (c.target?.sessionId !== existing || b.active().some((x) => x.run.sessionId === existing))
    )
      throw Error('关联对话已变更或正在执行');
    if (automaticSignal) {
      if (b.active().some((other) => other.run.automatic)) throw Error('已有自动任务正在运行');
      automaticSignal.throwIfAborted();
      claim(b, c);
    } else if (c.automation?.pending) throw Error('请先取消自动处理');
    c.run = {
      automatic: !!automaticSignal,
      ...(existing && { sessionId: existing, continued: true }),
      key,
      ...projects,
      deviceId,
      cwd: existing || deviceId ? cwd : ctx.workspaceRegistry.get(workspaceId).path,
      model,
      provider,
      preset,
      label: clean(selection.label, 512),
      live: true,
      supplement,
      includeComments: v.includeComments !== false,
      status: '准备派发',
      at: Date.now(),
    };
    b.save(c, '指派给 ' + c.run.label);
    return c;
  });
  const prompt = '[Kanban K-' + c.id + (existing ? ' · ' + key + '] ' : '] ') + assignmentText(c, c.run);
  try {
    if (existing) {
      const request = {
        sessionId: existing,
        requestId: key,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      };
      const signal = AbortSignal.timeout(30000);
      const ack = deviceId
        ? await ctx.get('agentConnect').session.routes.prompt(null, request, signal)
        : await controller.prompt(request, signal);
      if (!ack?.accepted) throw Error('对话未确认接收任务');
      return bind(b, c.id, key, existing);
    }
    const draftId = (deviceId ? 'session-' : 'session-kanban-') + key;
    ctx.get?.('agentConnect')?.recordDelegated?.([draftId]);
    const { sessionId } = await controller.create({
      sessionId: draftId,
      ...(!deviceId && { workspaceId, agentPreset: preset || undefined }),
    });
    automaticSignal?.throwIfAborted();
    b.run('INSERT OR IGNORE INTO generated_sessions VALUES(?)', sessionId);
    if (deviceId) {
      // Agento's existing dispatch endpoint requires a real, blank native draft.
      const draft = {
        draftId: sessionId,
        ...projects,
        deviceId,
        requestKey: key,
        text: prompt,
        cwd,
        model: model || undefined,
      };
      if (!automaticSignal) return draft;
      automaticSignal.throwIfAborted();
      const fresh = b.card(c.id);
      if (fresh.run?.key !== key || !fresh.run.live) throw Error('指派已取消');
      const result = await ctx.get('agentConnect').dispatchTask(draft);
      automaticSignal.throwIfAborted();
      if (!result?.sessionId) throw Error(result?.draftError?.message || '远程未确认');
      return bind(b, c.id, key, result.sessionId);
    }
    const agent = ctx.agents.get(sessionId);
    if (!agent) throw Error('无法取得新会话');
    if (projects.additionalDirs)
      await ctx.get('agentConnect').nativeRoots.save(sessionId, c.run.cwd, projects.additionalDirs);

    b.tx(() => {
      const fresh = b.card(c.id);
      if (fresh.run?.key !== key || !fresh.run.live) throw Error('指派已取消');
      fresh.run.sessionId = sessionId;
      b.save(fresh);
    });
    if (model) await agent.model.select({ provider, model });
    automaticSignal?.throwIfAborted();
    const ack = await controller.prompt(
      { sessionId, requestId: key, mode: 'queue', content: [{ type: 'text', text: prompt }] },
      AbortSignal.timeout(30000),
    );
    automaticSignal?.throwIfAborted();
    if (ack?.accepted === false || (automaticSignal && !ack?.accepted)) throw Error('对话未确认接收任务');
    return bind(b, c.id, key, sessionId);
  } catch (e) {
    if (!automaticSignal?.aborted) fail(b, c.id, key);
    throw e;
  }
}
export function fail(b, id, key) {
  b.tx(() => {
    const c = b.card(id);
    if (c.run?.key !== key || c.run.status !== '准备派发') return;
    c.run.live = false;
    c.run.status = '请核实派发结果';
    b.save(c, '未收到派发确认，请核实后再试');
  });
}
export function bind(b, id, key, sid) {
  return b.tx(() => {
    const c = b.card(id);
    if (
      c.run?.key !== key ||
      !c.run.live ||
      c.run.status !== '准备派发' ||
      !sid ||
      (c.run.deviceId && !c.run.continued
        ? !/^agent-connect-[0-9a-f]{64}$/.test(sid)
        : sid !== c.run.sessionId)
    )
      throw Error('派发记录不匹配');
    if (!c.run.continued) b.run('INSERT OR IGNORE INTO generated_sessions VALUES(?)', sid);
    Object.assign(c.run, { sessionId: sid, status: '已入队' });
    const { deviceId, cwd, label } = c.run;
    c.target = {
      sessionId: sid,
      deviceId: deviceId || '',
      cwd,
      label,
      title: c.run.continued ? c.target?.title : c.title,
    };
    b.save(c, c.run.continued ? '已接入已有对话' : '会话已创建');
    if (c.stage === 'active') {
      b.notify(c, 'active');
      b.notifyStage(c, 'active');
    } else b.move(c, 'active');
    return { sessionId: sid };
  });
}
export function progress(records, pending, id, key, continued = false) {
  const marker = '[Kanban K-' + id + (continued ? ' · ' + key : '') + '] ';
  const events = records.map((r) => r.event).filter(Boolean);
  const index = events.findIndex(
    (e) =>
      e.type === 'user/message' &&
      (e.data.source?.rpcId === key ||
        e.data.content?.some((p) => p.type === 'text' && p.text.startsWith(marker))),
  );
  if (index < 0) return null;
  const turn = events.slice(index + 1);
  const end = turn.find((e) => e.type === 'turn/end' || e.type === 'turn/start');
  if (end?.type === 'turn/end') {
    const reason = end.data.reason?.kind;
    const answer = turn
      .slice(0, turn.indexOf(end))
      .filter((e) => e.type === 'assistant/message')
      .map((e) =>
        e.data.message?.content
          ?.filter((p) => p.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n')
          .trim(),
      )
      .filter(Boolean)
      .at(-1)
      ?.slice(0, 12000);
    return reason === 'completed'
      ? { status: '等待验收', stage: 'review', ...(answer && { answer }) }
      : { status: reason === 'aborted' ? '已中断' : '执行失败', stage: 'todo' };
  }
  if (pending) return { status: '待回答' };
  const start = events.slice(0, index).findLastIndex((e) => e.type === 'turn/start');
  const steps = events.slice(Math.max(0, start)).filter((e) => e.type === 'step/start').length;
  return { status: steps ? '执行中 · 第 ' + steps + ' 步' : '执行中' };
}
export async function track(ctx, b, card, signal) {
  const { run, id } = card;
  if (run.shared) return;
  if (run.status === '准备派发') {
    if (Date.now() - run.at > 120000) fail(b, id, run.key);
    return;
  }
  let result;
  const sid = run.sessionId;
  const req = { address: { kind: 'session', sessionId: sid }, maxMessages: 16 };
  try {
    let page, pending;
    if (run.deviceId) {
      const bridge = ctx.get('agentConnect')?.session.routes;
      if (!bridge) throw Error();
      const subscription = new AbortController();
      const follow = bridge.follow(null, req, AbortSignal.any([signal, subscription.signal]));
      try {
        const opening = await follow.next();
        page = opening.value;
        pending = page?.projections?.values?.agentConnectPending;
      } finally {
        subscription.abort();
        await follow.return();
      }
    } else {
      const state = await ctx.sessionController.state({ sessionId: sid }, signal);
      pending = state.pendingInput.length > 0;
      page = await ctx.sessionController.page(req, signal);
    }
    result = progress(page.records, pending, id, run.key, run.continued);
  } catch {
    result = { status: '连接中断' };
  }
  if (signal.aborted || result?.status === run.status) return;
  if (!result) {
    if (Date.now() - run.at < 120000 || run.status === '未找到派发轮次') return;
    result = { status: '未找到派发轮次' };
  }
  b.tx(() => {
    const c = b.card(id);
    if (c.run?.key !== run.key || !c.run.live) return;
    c.run.status = result.status;
    if (result.answer && run.automatic) c.run.result = result.answer;
    c.run.live = !result.stage;
    b.save(c, result.status);
    if (result.stage) b.move(c, result.stage);
    else if (result.status === '待回答') {
      b.notify(c, 'waiting');
      b.notifyStage(c, 'waiting');
    }
  });
}

export async function runAutomation(ctx, b, signal) {
  if (signal.aborted || b.active().some((c) => c.run.automatic)) return;
  const row = b.q(
    "SELECT * FROM cards WHERE json_extract(body,'$.automation.pending')=1 ORDER BY id LIMIT 1",
  )[0];
  if (!row) return;
  const card = b.read(row);
  try {
    const cfg = validate(b, card);
    if (cfg.deviceId) {
      if (!ctx.get('agentConnect')?.dispatchTask) throw Error('请更新 agento');
    } else if (ctx.workspaceRegistry.get(cfg.workspaceId)?.path !== cfg.cwd) throw Error('工作区已变更');
    await launch(ctx, b, { ...cfg, id: card.id, rev: card.rev }, signal);
  } catch (e) {
    if (signal.aborted) return;
    b.tx(() => {
      const c = b.card(card.id);
      if (!c.automation?.pending || c.rev !== card.rev) return;
      c.automation = { label: c.automation.label, error: e.message.slice(0, 250) };
      b.save(c, '自动处理暂停 · ' + c.automation.error);
    });
  }
}

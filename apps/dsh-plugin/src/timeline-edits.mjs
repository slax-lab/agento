import { extend } from './service-extension.mjs';
import { enabled } from './enhancements.mjs';

// DSH's owner-only /timeline RPC validates requests before calling edit().
// Imported threads have no native session journal. Store only owner edits,
// never the provider transcript, and always join them back by session ID.
function resolve(view, target) {
  if (target.kind === 'report') {
    const report = view.reports.find((r) => r.id === target.report);
    if (report)
      return {
        start: new Date(report.start).toISOString(),
        end: new Date(report.end).toISOString(),
        summary: report.summary,
      };
  } else {
    const tree = view.trees.find((t) => t.id === target.tree);
    if (tree && target.kind === 'tree') return { treeTitle: tree.title, description: tree.description };
    const task = tree?.tasks.find((t) => t.id === target.task);
    if (task && target.kind === 'task')
      return {
        treeTitle: tree.title,
        taskTitle: task.title,
        status: task.status,
        note: task.note,
        description: task.details,
      };
  }
  throw Error('时间线已变化，请重新选择任务或报告');
}

const taskKey = (tree, task) => JSON.stringify([tree, task]);
export function withEdits(view, edits) {
  if (!edits) return view;
  for (const tree of view.trees)
    for (const task of tree.tasks) task.priority = edits.priorities?.[taskKey(tree.id, task.id)] ?? null;
  return { ...view, annotations: edits.annotations || [] };
}

export function editTimeline(view, edits, request) {
  const { action, target, id } = request;
  if (action === 'priority') {
    resolve(view, { kind: 'task', tree: request.tree, task: request.task });
    const priorities = { ...edits.priorities },
      key = taskKey(request.tree, request.task);
    if (request.priority === null) delete priorities[key];
    else priorities[key] = request.priority;
    return [{ ...edits, priorities }, { action }];
  }
  const annotations = [...(edits.annotations || [])],
    index = annotations.findIndex((n) => n.id === id);
  if (action === 'delivery') {
    const saved = annotations[index];
    if (!saved?.control) throw Error('时间线请求不存在');
    annotations[index] = { ...saved, control: { ...saved.control, delivery: request.delivery } };
    return [{ ...edits, annotations }, { action }];
  }
  if (action !== 'annotate' && action !== 'control')
    throw Error('外部 Agent 的任务树由源会话维护，不支持导入或删除');
  const context = resolve(view, target);
  const annotation = annotations[index] ?? {
    id,
    target,
    text: request.text,
    createdAt: Date.now(),
    reply: null,
    ...(action === 'control' && { control: { action: request.intent, delivery: 'sending', outcome: null } }),
  };
  if (
    annotation.text !== request.text ||
    JSON.stringify(annotation.target) !== JSON.stringify(target) ||
    annotation.control?.action !== request.intent
  )
    throw Error('批注编号已使用');
  if (index < 0) {
    if (annotations.length >= 512) throw Error('此会话的时间线批注已达上限');
    annotations.push(annotation);
  }
  return [
    { ...edits, annotations },
    { action, annotation, context, ...(action === 'control' && { dispatch: index < 0 }) },
  ];
}

export function installTimeline(ctx, source) {
  ctx.inject(['timeline'], (c) => {
    if (typeof c.timeline.edit !== 'function') return;
    let unit,
      records = {},
      closed = false;
    const ready = c.storage.backend
      .get('json')
      .kv.open({ name: 'agento_timeline', version: 1, tables: [], hasGlobal: true })
      .then(async (store) => {
        records = (await store.loadAll()).global ?? {};
        unit = store;
        if (closed) return;
        source.timelineEdits = records;
        for (const thread of source.threads.values()) thread.mirror?.update(thread, { report: true });
      })
      .catch((e) => c.logger.warn('无法读取时间线批注', e.message));
    let queue = ready;
    c.effect(() => async () => {
      closed = true;
      await queue;
      if (source.timelineEdits === records) delete source.timelineEdits;
      await unit?.close();
    });
    extend(c, c.timeline, 'edit', (original) => (input) => {
      const id = input?.sessionId;
      if (!id?.startsWith('agent-connect-')) return original(input);
      const write = queue.then(async () => {
        if (closed || !unit || source.disposed || !enabled(source.preferences?.state, 'timeline'))
          throw Error('时间线暂不可用');
        const thread = source.threads.get(id),
          view = thread?.mirror?.values.timeline;
        if (!view || !source.rows.has(id)) throw Error('请先打开目标对话');
        const [next, result] = editTimeline(view, records[id] || {}, input);
        const saved = { ...records, [id]: next };
        await unit.setGlobal(saved);
        records = saved;
        if (!closed) {
          source.timelineEdits = saved;
          const current = source.threads.get(id);
          current?.mirror?.update(current, { report: true });
        }
        return result;
      });
      queue = write.catch(() => {});
      return write;
    });
  });
}

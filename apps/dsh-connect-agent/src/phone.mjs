import { configure, rules, matches, limit } from './automation.mjs';
import { stages } from './stages.mjs';
import { linkedTo } from './board-tool.mjs';
import { linkedTask } from './links.mjs';

// No bot credentials, raw source bodies or arbitrary targets cross this boundary.
/** @returns {any} */
export function phoneBoard(ctx, b, input) {
  const { action, id, rev } = input;
  if (action === 'review') {
    reviewCard(b, input, '手机');
  } else if (action === 'moveRule' || action === 'setConcurrency') {
    if (b.revision !== input.revision) throw Error('规则已变更，请刷新');
    configure(ctx, b, input);
  } else if (action === 'toggleRule') {
    if (b.revision !== input.revision) throw Error('规则已变更，请刷新');
    configure(ctx, b, { action, id, enabled: input.enabled });
  } else if (action === 'queue') {
    if (b.revision !== input.revision) throw Error('规则已变更，请刷新');
    b.tx(() => {
      const c = b.card(id, rev);
      const r = rules(b).find((x) => x.id === input.rule && matches(b, c, x));
      if (!r || c.target?.sessionId || c.automation?.pending) throw Error('规则或任务已变化');
      c.automation = { pending: true, explicit: true, ruleId: r.id, label: r.label };
      b.save(c, '手机加入自动处理 · ' + r.label);
    });
  } else if (action === 'cancelAuto') configure(ctx, b, { action, id, rev });
  else if (action === 'move') {
    if (!stages.includes(input.stage)) throw Error('未知阶段');
    b.tx(() => {
      const c = b.card(id, rev);
      if (c.run?.live) throw Error('请先等待执行结束或停止跟踪');
      b.move(c, input.stage);
      b.note(id, '手机调整阶段');
    });
  } else if (action === 'reply') b.sendReply(id, rev, input.text);
  else if (action === 'session' || action === 'create' || action === 'link') return sessionBoard(b, input);
  else if (action !== 'list') throw Error('不支持该手机操作');
  const all = rules(b);
  const cards = b
    .q(
      "SELECT * FROM cards WHERE stage!='done' ORDER BY (stage='review' OR json_extract(body,'$.agentReply') IS NOT NULL) DESC, json_extract(body,'$.automation.pending')=1 DESC,id DESC LIMIT 120",
    )
    .map((r) => b.read(r));
  return {
    revision: b.revision,
    concurrency: limit(b),
    rules: all.map(({ id, label, enabled, model, kind, keyword, worktree, semantic, retries, minutes }) => ({
      id,
      label,
      enabled,
      model,
      kind,
      keyword,
      worktree,
      semantic,
      retries,
      minutes,
    })),
    cards: cards.map((c) => ({
      id: c.id,
      rev: c.rev,
      title: c.title,
      waitingFor: c.dependency && b.card(c.dependency).stage !== 'done' ? c.dependency : undefined,
      stage: c.stage,
      status: c.run?.status,
      live: !!c.run?.live,
      reviewable: reviewable(c),
      attempt: c.automation?.attempt,
      next: c.automation?.next,
      pending: !!c.automation?.pending,
      error: c.automation?.error,
      label: c.automation?.label,
      sessionId: c.run?.sessionId || c.target?.sessionId || c.chatId,
      summary: (c.agentReply?.text || c.run?.draft || c.run?.result)?.slice(0, 500),
      ...phoneReply(b, c),
      choices:
        !c.target?.sessionId && !c.automation?.pending
          ? all.filter((r) => matches(b, c, r)).map((r) => r.id)
          : [],
    })),
  };
}

export const reviewable = (c) =>
  !c.run?.live && !c.automation?.pending && c.stage !== 'done' && (c.stage === 'review' || !!c.agentReply);
export function reviewCard(b, input, origin) {
  const { id, rev } = input;
  if (!Number.isSafeInteger(rev) || !['accept', 'return'].includes(input.decision))
    throw Error('无效的验收操作');
  b.tx(() => {
    const c = b.card(id, rev);
    if (!reviewable(c)) throw Error('当前任务无法验收');
    b.move(c, input.decision === 'accept' ? 'done' : 'todo');
    b.note(id, input.decision === 'accept' ? origin + '通过验收' : origin + '退回待办');
  });
}

// What the phone needs to edit and send a reply. Sending stays a separate owner action.
function phoneReply(b, c) {
  const to = ['message', 'personal'].includes(c.source?.kind) ? 'message' : linkedTask(c) ? 'comment' : undefined;
  const sent =
    to && b.q("SELECT status FROM sends WHERE card=? AND stage='reply' ORDER BY id DESC LIMIT 1", c.id)[0]?.status;
  return {
    ...(to && { replyTo: to }),
    ...(to && c.agentReply && { reply: Array.from(c.agentReply.text).slice(0, 1500).join('') }),
    ...(sent && { sent }),
  };
}
const sessionCard = (b, c) => ({
  id: c.id,
  rev: c.rev,
  title: c.title,
  stage: c.stage,
  live: !!c.run?.live,
  status: c.run?.status,
  summary: c.agentReply?.text?.slice(0, 500),
  feishuTask: !!linkedTask(c),
  ...phoneReply(b, c),
});
// target is resolved by Agento from the phone's conversation key; the phone never names a session.
function sessionBoard(b, input) {
  const target = input.target;
  if (!target?.sessionId) throw Error('这个对话暂不支持关联看板');
  if (b.generatedSessions().includes(target.sessionId)) throw Error('共享 Agent 的对话不能关联负责人的看板');
  if (input.action === 'create') b.edit({ title: input.title, description: '', stage: 'todo' }, target);
  if (input.action === 'link') {
    const c = b.card(input.id, input.rev);
    if (c.run?.live) throw Error('任务正在执行，请先停止跟踪');
    b.edit({ ...c }, target);
    b.note(c.id, '手机关联到对话 · ' + target.title);
  }
  const all = b.list();
  return {
    cards: all.filter((c) => linkedTo(c, target.sessionId)).map((c) => sessionCard(b, c)),
    others: all
      .filter((c) => c.stage !== 'done' && !c.run?.live && !linkedTo(c, target.sessionId))
      .slice(0, 50)
      .map(({ id, rev, title }) => ({ id, rev, title })),
  };
}

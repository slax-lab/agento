import { configure, rules, matches, limit } from './automation.mjs';

// No bot credentials, raw source bodies or arbitrary targets cross this boundary.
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
      reviewable: reviewable(c),
      attempt: c.automation?.attempt,
      next: c.automation?.next,
      pending: !!c.automation?.pending,
      error: c.automation?.error,
      label: c.automation?.label,
      sessionId: c.run?.sessionId || c.target?.sessionId || c.chatId,
      summary: (c.agentReply?.text || c.run?.draft || c.run?.result)?.slice(0, 500),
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

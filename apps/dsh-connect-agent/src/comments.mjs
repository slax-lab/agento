import { linkedTask } from './links.mjs';
import { labels, stages } from './stages.mjs';

const endpoint = '/open-apis/task/v2/comments';
export function taskDetails(t) {
  return {
    description: String(t.description || '')
      .trim()
      .slice(0, 12000),
    creatorName: t.creator?.name,
    start: t.start || null,
    due: t.due || null,
    completedAt: Number(t.completed_at) || null,
    assignees: t.members
      ?.filter((x) => x.role === 'assignee')
      .map((x) => x.name || x.id)
      .filter(Boolean),
    attachments: t.attachments?.map((a) => a.name).filter(Boolean),
    subtasks: t.subtask_count || 0,
  };
}

export async function readComments(invoke, guid) {
  const rows = new Map();
  const seen = new Set();
  let token;
  do {
    const data = await invoke([
      'api',
      'GET',
      endpoint,
      '--as',
      'user',
      '--params',
      JSON.stringify({
        resource_type: 'task',
        resource_id: guid,
        user_id_type: 'open_id',
        direction: 'desc',
        page_size: 50,
        page_token: token,
      }),
    ]);
    if (!Array.isArray(data.items) && data.items != null) throw Error('评论格式异常');
    for (const x of data.items || []) {
      if (!x.id || !x.content || (x.resource_id && x.resource_id !== guid)) continue;
      rows.set(x.id, {
        id: x.id,
        content: String(x.content).slice(0, 6000),
        author: x.creator?.name || x.creator?.id || '飞书成员',
        at: Number(x.created_at) || 0,
        parent: x.reply_to_comment_id || '',
      });
    }
    token = data.has_more && data.page_token;
    if (data.has_more && (!token || seen.has(token))) throw Error('评论分页异常');
    seen.add(token);
  } while (token && rows.size < 100);
  return {
    comments: [...rows.values()].slice(0, 100).sort((a, b) => a.at - b.at),
    older: !!token || rows.size > 100,
  };
}

// Rotate through the oldest checks. Unchanged pages do not invalidate an
// open editor or force a new board snapshot on every tick.
export async function syncComments(b, cfg, invoke, eligible) {
  if (!cfg.readComments) return;
  const items = b
    .list()
    .filter(
      (c) =>
        eligible.has(linkedTask(c)?.guid) &&
        linkedTask(c)?.account === cfg.account &&
        linkedTask(c)?.profile === cfg.profile,
    );
  const checked = new Map(b.q('SELECT card,at FROM comment_checks').map((x) => [x.card, x.at]));
  items.sort((a, b) => (checked.get(a.id) || 0) - (checked.get(b.id) || 0));
  let failures = 0;
  for (const c of items.slice(0, 16)) {
    const { guid } = linkedTask(c);
    try {
      const page = await readComments(invoke, guid);
      const current = b.card(c.id),
        task = linkedTask(current);
      if (!task || task.guid !== guid || task.account !== cfg.account || task.profile !== cfg.profile)
        continue;
      if (JSON.stringify(task.comments) !== JSON.stringify(page.comments) || task.older !== page.older)
        b.tx(() => {
          Object.assign(task, page);
          b.save(current, '飞书评论已同步');
        });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      failures++;
    }
    b.run('INSERT OR REPLACE INTO comment_checks VALUES(?,?)', c.id, Date.now());
  }
  if (failures) throw Error(failures + ' 条任务评论读取失败，保留上次同步内容');
}

export function commentText(stage) {
  return (
    {
      active: '已开始处理，完成后交由负责人验收。',
      review: '已提交验收，等待负责人确认。',
      waiting: '执行中需要补充信息，请负责人查看待回答的问题。',
      done: '任务已完成。',
      reopen: '任务已重新打开。',
      failed: '本轮执行未完成，已退回待办，等待负责人跟进。',
    }[stage] || '任务阶段已更新为「' + labels[stages.indexOf(stage)] + '」。'
  );
}

export function commentAllowed(cfg, card) {
  const t = linkedTask(card);
  return !!(
    t &&
    cfg.enabled &&
    cfg.tasks &&
    cfg.writeComments &&
    t.account === cfg.account &&
    t.profile === cfg.profile
  );
}

export async function postStage(b, cfg, item, invoke, user, getTask) {
  const c = b.card(item.card),
    t = linkedTask(c);
  const reply = item.stage === 'reply';
  if (!commentAllowed(cfg, c) || (!reply && !c.stageComments)) throw Error('未启用阶段评论');
  await getTask(invoke, t.guid, user);
  const fresh = b.card(c.id);
  const stage = item.stage === 'failed' ? 'todo' : item.stage;
  if (reply) {
    if (!fresh.outgoing || linkedTask(fresh)?.key !== t.key) throw Error('回复内容或关联任务已变化');
  } else if (
    !fresh.stageComments ||
    linkedTask(fresh)?.key !== t.key ||
    (stage === 'waiting'
      ? fresh.run?.status !== '待回答'
      : stage === 'reopen'
        ? fresh.stage === 'done'
        : stage !== fresh.stage)
  )
    throw Error('任务阶段已变化，未发表评论');
  const result = await invoke([
    'api',
    'POST',
    endpoint,
    '--as',
    'user',
    '--params',
    JSON.stringify({ user_id_type: 'open_id' }),
    '--data',
    JSON.stringify({
      resource_type: 'task',
      resource_id: t.guid,
      content: reply ? fresh.outgoing : commentText(item.stage),
    }),
  ]);
  if (!result?.comment?.id) throw Error('未确认评论发送结果，请先核对飞书再重试');
}

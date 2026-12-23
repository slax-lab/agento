import { reviewCard, reviewable } from './phone.mjs';
import { botReplies } from './permissions.mjs';

// Only existing destinations. Do not expose source credentials, sender IDs,
// permission lists, target bindings or arbitrary message destinations.
export async function remoteBoard(b, command, action, p, sources) {
  if (action === 'board.list') {
    const offset = p.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('分页无效');
    const cards = b.q(
      "SELECT * FROM cards ORDER BY (stage='review' OR json_extract(body,'$.agentReply') IS NOT NULL) DESC,stage='inbox' DESC,stage='done',id DESC LIMIT 21 OFFSET ?",
      offset,
    );
    return {
      revision: b.revision,
      more: cards.length > 20,
      cards: cards.slice(0, 20).map((row) => {
        const c = b.read(row);
        return {
          id: c.id,
          rev: c.rev,
          title: c.title,
          stage: c.stage,
          description: c.description?.slice(0, 12000),
          result: c.run?.result?.slice(0, 12000),
          source: c.source?.kind,
          review: reviewable(c),
          reply: c.stage === 'done' && ['message', 'personal'].includes(c.source?.kind),
        };
      }),
      sources: Object.entries(sources).map(([id, s]) => ({ id, enabled: s.read() })),
      bots: b
        .shares()
        .filter((x) => x.config.account)
        .map(({ id, config: c }) => ({
          id,
          name: c.name || c.label,
          enabled: c.enabled,
          revision: c.revision,
          stream: c.stream !== false,
          reaction: c.reaction !== false,
          groupMentions: !!c.groupMentions,
        })),
    };
  }
  if (action === 'board.review' || action === 'board.reply') {
    if (!Number.isSafeInteger(p.id) || !Number.isSafeInteger(p.rev)) throw Error('请刷新任务');
    if (action === 'board.review') return reviewCard(b, p, '配对电脑');
    if (p.confirm !== p.id) throw Error('请确认回复原消息');
    await command({ action: 'replyDone', id: p.id, rev: p.rev });
    return;
  }
  if (typeof p.enabled !== 'boolean') throw Error('请选择是否启用');
  if (action === 'board.source' && typeof p.id === 'string' && Object.hasOwn(sources, p.id)) {
    if (p.revision !== b.revision) throw Error('数据源已变化，请刷新');
    await sources[p.id].write(String(p.enabled));
    return;
  }
  if (action === 'board.bot' && ['enabled', 'reaction', 'stream', 'groupMentions'].includes(p.field)) {
    const share = b.shares().find((x) => x.id === p.id && x.config.account);
    if (!share || !p.revision || p.revision !== share.config.revision)
      throw Error('共享 Agent 已变化，请刷新');
    if (!share.config.enabled && p.field !== 'enabled') throw Error('请先启用共享 Agent');
    await command({
      ...share.config,
      ...botReplies(share.bot, true),
      action: 'sharing',
      profile: share.bot.profile,
      shareId: p.id,
      [p.field]: p.enabled,
    });
    return;
  }
  throw Error('未开放此看板操作');
}

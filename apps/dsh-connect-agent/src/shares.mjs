import { randomUUID } from 'node:crypto';
import { apiSettings, routes } from './api-access.mjs';
import { botSettings, identity } from './feishu.mjs';
import { configure } from './sharing.mjs';
import { monitoring } from './permissions.mjs';
import { clean } from './store.mjs';

// The unqualified keys are also used by the original group monitor. Keep one
// listener per Feishu application, even when CLI profiles alias the same app.
export function assertAvailable(b, id, bot) {
  if (!bot.enabled) return;
  for (const other of b.shares()) {
    if (other.id === id || !other.bot.enabled) continue;
    if (bot.profile === other.bot.profile || bot.appAccount === (other.bot.appAccount || other.bot.account))
      throw Error(
        '这个机器人已被「' +
          (other.config.name || other.bot.botName || '飞书群监控') +
          '」使用，请为另一个 Agent 选择不同的机器人',
      );
  }
}

export function invalidateBotReplies(b, id) {
  b.run(
    `UPDATE sends SET status='check', error='配置已修改，请核对回写'
    WHERE kind='message' AND status IN ('waiting','sending') AND card IN
    (SELECT id FROM cards WHERE coalesce(json_extract(body,'$.source.shareId'),'')=?)`,
    id,
  );
}

export async function saveShare(b, v, agent, signal, verify = identity) {
  const fresh = v.shareId === 'new';
  const primary = b.bot();
  const id = fresh
    ? !b.sharing().account && !primary.dm && (!monitoring(primary) || primary.profile === (v.profile || ''))
      ? ''
      : randomUUID()
    : v.shareId;
  if (!fresh && !b.shares().some((x) => x.id === id && (x.config.account || x.bot.dm)))
    throw Error('共享 Agent 已移除');
  const prior = b.bot(id);
  const prev = b.sharing(id);
  if (fresh && id === '') v = { ...v, revision: prev.revision };
  if (!v.enabled && (fresh || !prev.account)) throw Error('请先配置共享 Agent');
  const bot = botSettings(prior, { ...v, source: 'dm', profile: v.enabled ? v.profile : prior.profile });
  if (v.enabled) {
    const info = await verify(bot.profile, signal, true);
    if (
      prior.enabled &&
      prior.profile === bot.profile &&
      prior.appAccount &&
      prior.appAccount !== info.appAccount
    )
      throw Error('机器人身份已变化，请先停用再重新绑定');
    bot.botName = info.name;
    bot.appAccount = info.appAccount;
    bot.account =
      prior.profile === bot.profile &&
      (prior.appAccount === info.appAccount || prior.account === info.account)
        ? prior.account
        : info.appAccount;
  } else {
    Object.assign(bot, { botName: prior.botName, account: prior.account, appAccount: prior.appAccount });
  }
  if (id) bot.shareId = id;
  const config = await configure(b, v, agent, bot, id);
  signal.throwIfAborted();
  if (JSON.stringify(prior) !== JSON.stringify(b.bot(id))) throw Error('机器人配置已更新，请重新打开');
  assertAvailable(b, id, bot);
  config.name = v.name?.trim() ? clean(v.name, 64) : bot.botName || config.label;
  b.tx(() => {
    if (!v.enabled || bot.account !== prior.account || bot.profile !== prior.profile)
      invalidateBotReplies(b, id);
    b.set(id ? 'feishu:' + id : 'feishu', bot);
    b.set(id ? 'sharing:' + id : 'sharing', config);
  });
  return id;
}

export function removeShare(b, { shareId: id, revision }) {
  const entry = b.shares().find((x) => x.id === id);
  if (!entry || (!entry.config.account && !entry.bot.dm) || entry.config.revision !== revision)
    throw Error('共享设置已更新，请重新打开');
  b.tx(() => {
    invalidateBotReplies(b, id);
    if (id) b.run('DELETE FROM settings WHERE key IN (?,?)', 'sharing:' + id, 'feishu:' + id);
    else {
      // The default slot can be reused. Its old credentials must not grant
      // access to a different Agent later created in that slot.
      const cfg = apiSettings(b);
      const removed = randomUUID();
      for (const token of cfg.tokens)
        token.models = routes(token).map((m) => m.shareId === '' ? { ...m, shareId: removed } : m);
      b.set('agentApi', cfg);
      b.set('sharing', { revision: randomUUID(), instance: randomUUID() });
      b.set(
        'feishu',
        monitoring(entry.bot) ? { ...entry.bot, dm: false, dmFeedback: false, dmReplyDone: false } : {},
      );
    }
  });
}

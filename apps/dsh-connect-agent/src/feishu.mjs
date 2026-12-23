import {
  catalog,
  mappingKey,
  validateMapping,
  taskLists,
  taskMapping,
  customValue,
  fieldValue,
  mappedStage,
} from './tasklists.mjs';
import { taskDetails, syncComments, postStage } from './comments.mjs';
import { groupRouter, groupCard } from './mentions.mjs';
import { botReplies, monitoring, canReplyToBot, sharedSource } from './permissions.mjs';
import { linkedTask } from './links.mjs';
import { hasAccess, startInboxPolling, syncMessages } from './inbox.mjs';
import { shareInbox, recoverShared } from './sharing.mjs';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { labels, stages } from './stages.mjs';
const exec = promisify(execFile);
export const env = {
  ...process.env,
  PATH: [
    process.env.PATH,
    homedir() + '/.local/bin',
    homedir() + '/.local/devtools/node/current/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].join(':'),
};
export function settings(input) {
  const profile = String(input.profile || '').trim();
  if (profile && !/^[\p{L}\p{N}._-]{1,80}$/u.test(profile)) throw Error('CLI 配置名无效');
  const groups = (input.groups || []).map((g) => {
    const words = String(g.words || '')
      .split(/[，,\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (!/^oc_[\w-]+$/.test(g.id) || !words.length || words.length > 30) throw Error('请选择群并填写关键词');
    return { id: g.id, name: String(g.name || '').slice(0, 100), words: words.join(', ') };
  });
  if (input.enabled && !input.dm && !groups.length && !input.tasks) throw Error('请至少选择一个来源');
  return {
    profile,
    groups,
    enabled: !!input.enabled,
    dm: !!input.dm,
    tasks: !!input.tasks,
    writeTasks: !!(input.writeTasks && input.tasks),
    feedback: !!input.feedback,
    replyDone: !!(input.replyDone ?? input.feedback),
  };
}
// Apply just the edited source. A shared CLI listener must keep the other
// source's subscription, rules and reply grants, even for a stale client.
export function botSettings(prior, input) {
  const dm = input.source === 'dm';
  if (!dm && input.source !== 'groups') throw Error('请重新打开数据源设置');
  const other = dm ? monitoring(prior) : !!(prior.enabled && prior.dm);
  const profile = settings({ profile: input.profile }).profile;
  const changed = profile !== (prior.profile || '');
  if (other && changed) throw Error('请先停用同一机器人上的其他数据源，再切换机器人');
  const base = changed ? {} : prior;
  const enabled = !!input.enabled;
  const groupEnabled = dm ? other : enabled;
  const groups = dm || !enabled ? base.groups : input.groups;
  if (groupEnabled && !groups?.length) throw Error('请选择群并填写关键词');
  const groupReplies = dm ? botReplies(base, false) : input;
  const privateReplies = dm ? input : botReplies(base, true);
  return {
    ...settings({
      profile,
      enabled: enabled || other,
      dm: dm ? enabled : other,
      groups,
      feedback: groupReplies.feedback,
      replyDone: groupReplies.replyDone,
    }),
    groupEnabled,
    dmFeedback: !!privateReplies.feedback,
    dmReplyDone: !!privateReplies.replyDone,
  };
}
const options = (p) => (p ? ['--profile', p] : []);
export async function call(profile, args, signal) {
  let result;
  try {
    const { stdout } = await exec('lark-cli', [...options(profile), ...args], {
      env,
      timeout: 20000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    });
    result = JSON.parse(stdout);
  } catch (e) {
    signal?.throwIfAborted();
    if (
      args[0] === 'auth' &&
      args[1] === 'status' &&
      /not configured|no profile|config init|未配置/i.test(e.stderr || '')
    )
      throw Error('请先快速创建或接入已有飞书应用');
    if (e.code === 'ENOENT') throw Error('未找到 lark-cli，请安装后重启 DSH');
    throw Error('飞书请求失败，请检查 CLI 登录、身份及应用权限');
  }
  if (result.ok === false || result.code) throw Error('飞书拒绝请求，请检查授权');
  return result.data ?? result;
}
export async function identity(profile, signal, verify = false) {
  const auth = await call(profile, ['auth', 'status', ...(verify ? ['--verify'] : [])], signal);
  if (verify === true && auth.identities?.bot?.verified !== true)
    throw Error('机器人验证失败，请检查应用凭据、网络与机器人能力');
  if (!auth.appId) throw Error('请先配置飞书 CLI');
  const info = auth.identities?.user;
  const user = auth.userOpenId || info?.openId;
  return {
    account: createHash('sha256')
      .update(JSON.stringify([auth.appId, user]))
      .digest('hex'),
    appAccount: createHash('sha256')
      .update(JSON.stringify([auth.appId, null]))
      .digest('hex'),
    user,
    available: !!info?.available && (!verify || info.verified === true),
    scope: info?.scope,
    userName: info?.userName,
    appId: auth.appId,
    brand: auth.brand,
    botId: auth.identities?.bot?.openId,
    name: auth.identities?.bot?.appName || auth.appId,
  };
}
export async function groups(profile) {
  const rows = [];
  let cursor;
  do {
    const page = await call(profile, [
      'im',
      '+chat-list',
      '--as',
      'bot',
      '--page-size',
      '100',
      ...(cursor ? ['--page-token', cursor] : []),
    ]);
    for (const c of page.chats || []) rows.push({ id: c.chat_id, name: c.name || c.chat_id });
    cursor = page.has_more && page.page_token;
  } while (cursor && rows.length < 2000);
  return rows;
}
function matches(cfg, chat, text) {
  return cfg.groups.find(
    (g) => g.id === chat && g.words.split(', ').some((w) => text.toLowerCase().includes(w.toLowerCase())),
  );
}
export function receive(board, cfg, m) {
  // Older CLI versions only have sender_id. Never echo a status reply back into the inbox.
  const human = m.sender_type
    ? m.sender_type === 'user'
    : /^ou_[\w-]+$/.test(m.sender_id) && !/^K-\d+ · /.test(m.content);
  if (
    !cfg.enabled ||
    !/^om_[\w-]+$/.test(m.message_id) ||
    !/^oc_[\w-]+$/.test(m.chat_id) ||
    !human ||
    (m.message_type && !['text', 'post'].includes(m.message_type)) ||
    typeof m.content !== 'string' ||
    !m.content.trim()
  )
    return;
  const dm = m.chat_type === 'p2p';
  if (board.q('SELECT id FROM shared_events WHERE id=?', cfg.account + '/im/' + m.message_id).length) return;
  const group = m.chat_type === 'group' && monitoring(cfg) && matches(cfg, m.chat_id, m.content);
  if (!(dm && cfg.dm) && !group) return;
  const src = {
    kind: 'message',
    ...(cfg.shareId ? { shareId: cfg.shareId } : {}),
    sender: m.sender_id,
    profile: cfg.profile,
    account: cfg.account,
    key: cfg.account + '/im/' + m.message_id,
    name: dm ? '机器人私信' : group.name,
    chat: m.chat_id,
    message: m.message_id,
    dm,
  };
  if (board.q('SELECT id FROM cards WHERE origin=?', src.key).length) return;
  board.tx(() => {
    const body = m.content.trim();
    const title = body.split('\n')[0].slice(0, 85).trim();
    board.add(title, body.slice(title.length).trim().slice(0, 12000), src);
  });
}
const finished = (t) => Number(t.completed_at) > 0 || t.status === 'done';
export function importTask(b, cfg, task, existing) {
  if (!task.guid || !task.summary?.trim()) return;
  const done = finished(task);
  const lists = taskLists(task);
  const mapping = taskMapping(b, { ...cfg, lists });
  const mapped = mappedStage(task, mapping);
  const state = JSON.stringify([mapping?.id, mapping?.field, fieldValue(task, mapping || {}), mapped]);
  if (!existing) {
    if (done) return;
    const created = b.add(task.summary.trim().slice(0, 180), String(task.description || '').slice(0, 12000), {
      profile: cfg.profile,
      account: cfg.account,
      kind: 'task',
      key: cfg.account + '/task/' + task.guid,
      guid: task.guid,
      ...taskDetails(task),
      creator: task.creator?.id,
      name: '飞书任务',
      url: task.url,
      done: false,
      summary: task.summary,
      lists,
      state,
    });
    if (created && mapped && mapped !== 'inbox') b.move(created, mapped, true);
    return created;
  }
  const c = b.card(existing.id),
    s = linkedTask(c);
  // A delayed list response must not undo a more recent local completion.
  if (existing.rev !== c.rev || s.guid !== task.guid || s.account !== cfg.account) return;
  const details = taskDetails(task);
  if (Object.keys(details).some((key) => JSON.stringify(s[key]) !== JSON.stringify(details[key]))) {
    if (c.source?.kind === 'task' && (!c.description || c.description === s.description))
      c.description = details.description;
    Object.assign(s, details);
    b.save(c, '飞书任务详情已更新');
  }
  if (task.creator?.id && s.creator !== task.creator.id) {
    s.creator = task.creator.id;
    b.save(c);
  }
  if (task.url && task.url !== s.url) {
    s.url = task.url;
    b.save(c);
  }
  if (s.summary !== task.summary) {
    if (c.source?.kind === 'task' && c.title === s.summary?.trim().slice(0, 180))
      c.title = task.summary.trim().slice(0, 180);
    s.summary = task.summary;
    b.save(c, '飞书标题变更');
  }
  const pending = b.q(
    "SELECT 1 FROM sends WHERE id=(SELECT MAX(id) FROM sends WHERE card=? AND kind='task') AND status IN ('waiting','sending','error','check')",
    c.id,
  ).length;
  if (pending) return;
  const changed = s.state !== state;
  if (c.run?.live && c.syncTask !== false && (s.done !== done || (changed && mapped && c.stage !== mapped)))
    return;
  if (changed || JSON.stringify(s.lists) !== JSON.stringify(lists)) {
    s.state = state;
    s.lists = lists;
    b.save(c);
  }
  const completionChanged = s.done !== done;
  if (completionChanged) {
    s.done = done;
    b.save(c, done ? '飞书已完成' : '飞书已重开');
  }
  if (completionChanged || (mapped && changed && mapped !== c.stage)) {
    if (c.syncTask === false) return;
    b.move(c, mapped && changed ? mapped : done ? 'done' : 'todo', true);
  }
}
const taskGet = (guid) => [
  'task',
  'tasks',
  'get',
  '--as',
  'user',
  '--params',
  JSON.stringify({ task_guid: guid, user_id_type: 'open_id' }),
];
async function getTask(invoke, guid, user) {
  const { task } = await invoke(taskGet(guid));
  if (
    !task ||
    task.guid !== guid ||
    !user ||
    !task.members?.some((m) => m.role === 'assignee' && m.id === user)
  )
    throw Error('请确认任务仍指派给当前用户');
  return task;
}
export async function syncTasks(b, cfg, invoke, user) {
  const eligible = new Set();
  const known = new Map(
    b
      .list()
      .filter((c) => linkedTask(c)?.account === cfg.account && linkedTask(c).profile === cfg.profile)
      .map((c) => [linkedTask(c).guid, c]),
  );
  let token;
  do {
    const data = await invoke([
      'task',
      'tasks',
      'list',
      '--as',
      'user',
      '--params',
      JSON.stringify({
        type: 'my_tasks',
        user_id_type: 'open_id',
        page_size: 50,
        completed: false,
        page_token: token,
      }),
    ]);
    if (!Array.isArray(data.items) && data.items != null) throw Error('任务列表返回异常');
    b.tx(() => {
      for (const t of data.items || []) {
        if (t.members?.length && !t.members.some((m) => m.role === 'assignee' && m.id === user)) continue;
        if (
          !known.has(t.guid) &&
          b.q(
            "SELECT id FROM cards WHERE json_extract(body,'$.feishuTask.key')=?",
            cfg.account + '/task/' + t.guid,
          ).length
        )
          continue;
        eligible.add(t.guid);
        importTask(b, cfg, t, known.get(t.guid));
        known.delete(t.guid);
      }
    });
    token = data.has_more && data.page_token;
  } while (token);
  let skipped = 0;
  for (const [guid, c] of known) {
    if (linkedTask(c).done && !taskMapping(b, linkedTask(c))) continue;
    try {
      const task = await getTask(invoke, guid, user);
      eligible.add(guid);
      b.tx(() => importTask(b, cfg, task, c));
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      skipped++;
    }
  }
  await syncComments(b, cfg, invoke, eligible);
  if (skipped) throw Error(skipped + ' 条任务已转派或无法读取');
}
async function createLinkedTask(b, child, cfg, item, invoke, user) {
  const plan = child.creation;
  if (linkedTask(child) && !plan) return;
  if (
    !plan ||
    !cfg.enabled ||
    !cfg.tasks ||
    !cfg.writeTasks ||
    cfg.profile !== plan.profile ||
    cfg.account !== plan.account ||
    !user
  )
    throw Error('请重新连接创建规则所用的飞书收件箱');
  const parent = plan.from ? b.card(plan.from) : child;
  if (plan.from && parent.stage !== 'done') throw Error('原任务已重开');
  const members = [{ id: user, type: 'user', role: 'assignee' }];
  if (plan.watch) {
    const src = parent.source;
    const bot = b.bot(src?.shareId);
    if (
      !src ||
      src.profile !== cfg.profile ||
      (src.kind === 'message'
        ? !bot.enabled || bot.profile !== src.profile || bot.account !== src.account
        : cfg.account !== src.account)
    )
      throw Error('关注人来源已变化');
    let id;
    if (src.kind === 'task') {
      const task = await getTask(invoke, src.guid, user);
      if (task.creator?.type && task.creator.type !== 'user') throw Error('原任务创建者不是用户');
      id = task.creator?.id || src.creator;
    } else if (src.kind === 'personal' || src.kind === 'message') {
      id = src.sender;
      if (!id) {
        const reply = await invoke([
          'im',
          '+messages-mget',
          '--as',
          src.kind === 'personal' ? 'user' : 'bot',
          '--message-ids',
          src.message,
          '--format',
          'json',
        ]);
        id = reply.messages?.find((x) => x.message_id === src.message && x.chat_id === src.chat)?.sender?.id;
      }
    }
    if (!/^ou_[\w-]+$/.test(id)) throw Error('未找到原消息发送人或任务创建人，请核对来源');
    if (id !== user) members.push({ id, type: 'user', role: 'follower' });
  }
  if (plan.list && !(await catalog(invoke)).some((x) => x.id === plan.list))
    throw Error('所选飞书清单不可用，未改为个人任务');
  const mapping = plan.list ? b.setting(mappingKey(cfg, plan.list)) : undefined;
  const custom_fields = customValue(mapping, child.stage);
  const { task } = await invoke([
    'task',
    'tasks',
    'create',
    '--as',
    'user',
    '--params',
    JSON.stringify({ user_id_type: 'open_id' }),
    '--data',
    JSON.stringify({
      summary: plan.summary,
      members,
      client_token: item.nonce,
      ...(plan.list && { tasklists: [{ tasklist_guid: plan.list }] }),
      custom_fields,
    }),
  ]);
  if (!task?.guid) throw Error('飞书未确认新任务，请先核对');
  b.tx(() => {
    const c = b.card(child.id);
    const key = cfg.account + '/task/' + task.guid;
    const prior = b.q('SELECT id FROM cards WHERE origin=?', key)[0];
    if (prior && prior.id !== child.id) throw Error('飞书任务已收录到 K-' + prior.id + '，请核对');
    c.feishuTask = {
      kind: 'task',
      profile: cfg.profile,
      account: cfg.account,
      key,
      guid: task.guid,
      url: task.url,
      summary: plan.summary,
      creator: user,
      lists: plan.list ? [plan.list] : [],
      state: JSON.stringify([
        mapping?.id,
        mapping?.field,
        fieldValue(task, mapping || {}),
        mappedStage(task, mapping),
      ]),
      done: false,
      name: '飞书任务',
    };
    delete c.creation;
    b.save(c, '已关联新建的飞书任务');
    if (c.stage === 'done' || (mapping?.map?.[c.stage] && fieldValue(task, mapping) !== mapping.map[c.stage]))
      b.notifyTask(c, c.stage);
  });
}
export async function send(b, cfg, item, invoke, user) {
  if (item.kind === 'comment') return postStage(b, cfg, item, invoke, user, getTask);
  const c = b.card(item.card),
    s = item.kind === 'task' ? linkedTask(c) : c.source;
  if (item.kind === 'create') return createLinkedTask(b, c, cfg, item, invoke, user);
  if (!s || !cfg.enabled || cfg.account !== s.account || cfg.profile !== s.profile)
    throw Error('飞书连接已变化');
  if (item.kind !== s.kind) throw Error('回写身份与来源不一致');
  if (item.kind !== 'task' && item.stage !== 'reply' && !c.replySource) throw Error('该卡片未开启对话回执');
  if (s.shared) {
    const share = b.sharing(s.shareId);
    if ((s.shareId || '') !== (cfg.shareId || '')) throw Error('共享机器人不匹配');
    if (!sharedSource(share, s)) throw Error('共享授权已变化');
  }
  if (item.kind === 'task') {
    if (c.syncTask === false || s.kind !== 'task' || !cfg.tasks || !cfg.writeTasks)
      throw Error('任务回写已关闭');
    let task = await getTask(invoke, s.guid, user);
    const done = item.stage === 'done';
    // A field-only move must never reopen a task completed concurrently in Feishu.
    const syncCompletion = done || item.stage === 'reopen';
    if (!syncCompletion && finished(task) !== s.done) throw Error('飞书完成状态已变化，请刷新后确认');
    if ((c.stage === 'done') !== done || (!['done', 'reopen'].includes(item.stage) && c.stage !== item.stage))
      throw Error('任务已变更，请核对状态');
    const mapping = taskMapping(b, s);
    const custom_fields = customValue(mapping, c.stage);
    const current = () => {
      const fresh = b.card(c.id);
      if (
        fresh.stage !== c.stage ||
        fresh.syncTask === false ||
        JSON.stringify(taskMapping(b, linkedTask(fresh))) !== JSON.stringify(mapping)
      )
        throw Error('任务或清单映射已变化，请核对状态');
    };
    current();
    if (
      syncCompletion &&
      finished(task) !== done &&
      (Object.keys(task.custom_complete || {}).length ||
        task.members.filter((m) => m.role === 'assignee').length > 1)
    )
      throw Error('请在飞书确认多人或自定义任务');
    if (custom_fields && taskMapping(b, { ...s, lists: taskLists(task) })?.id !== mapping.id)
      throw Error('任务所属清单或映射已变化，请刷新');
    if (custom_fields && fieldValue(task, mapping) !== mapping.map[c.stage]) {
      await invoke([
        'task',
        'tasks',
        'patch',
        '--as',
        'user',
        '--params',
        JSON.stringify({ task_guid: s.guid, user_id_type: 'open_id' }),
        '--data',
        JSON.stringify({ task: { custom_fields }, update_fields: ['custom_fields'] }),
      ]);
      task = await getTask(invoke, s.guid, user);
      if (fieldValue(task, mapping) !== mapping.map[c.stage])
        throw Error('飞书尚未确认清单状态，请核对后重试');
      current();
    }
    if ((b.card(c.id).stage === 'done') !== done) throw Error('任务已变更，请核对状态');
    if (syncCompletion && finished(task) !== done) {
      await invoke(['task', done ? '+complete' : '+reopen', '--as', 'user', '--task-id', s.guid]);
      // The CLI can report success without returning a task. Read the same
      // GUID back before marking the local write confirmed.
      task = await getTask(invoke, s.guid, user);
      if (finished(task) !== done) throw Error('飞书尚未确认任务状态，请核对后重试');
    }
    b.tx(() => {
      const fresh = b.card(c.id);
      current();
      if ((fresh.stage === 'done') !== done) return;
      if (mapping)
        linkedTask(fresh).state = JSON.stringify([
          mapping.id,
          mapping.field,
          fieldValue(task, mapping),
          mappedStage(task, mapping),
        ]);
      linkedTask(fresh).done = finished(task);
      linkedTask(fresh).completedAt = finished(task) ? Number(task.completed_at) || null : null;
      b.save(fresh);
    });
    return;
  }
  const personal = s.kind === 'personal';
  if (!/^om_[\w-]+$/.test(s.message)) throw Error('原消息不可用');
  if (item.stage === 'reply') {
    if (!c.outgoing) throw Error('回复内容已撤回');
    if (personal ? !user || !cfg.replyDone : s.kind !== 'message' || !cfg.enabled)
      throw Error(personal ? '请在个人收件箱开启「以本人身份回复原消息」' : '未授权回复原消息');
    await invoke([
      'im',
      '+messages-reply',
      '--as',
      personal ? 'user' : 'bot',
      '--message-id',
      s.message,
      '--idempotency-key',
      item.nonce,
      ...(s.dm || (s.shared && !s.threadId) ? [] : ['--reply-in-thread']),
      ...(s.shared ? groupCard(c.outgoing, 'Agento · K-' + c.id) : ['--text', c.outgoing]),
    ]);
    return;
  }
  if (item.stage === 'waiting' ? c.run?.status !== '待回答' : item.stage !== c.stage)
    throw Error('进度已变更，请核对状态');
  if (personal) {
    if (!user || !cfg.replyDone || item.stage !== 'done' || !(s.dm ? cfg.privateChats : cfg.mentions))
      throw Error('未授权个人完成回复');
  } else if (s.kind !== 'message' || !canReplyToBot(cfg, s, item.stage)) throw Error('未启用该会话的回执');
  const status = item.stage === 'waiting' ? '需要补充信息' : labels[stages.indexOf(item.stage)];
  const body =
    item.stage === 'done'
      ? (!s.shared && c.completionReply) || '这项任务已完成。'
      : 'K-' + c.id + ' · ' + status;
  await invoke([
    'im',
    '+messages-reply',
    '--as',
    personal ? 'user' : 'bot',
    '--message-id',
    s.message,
    '--idempotency-key',
    item.nonce,
    ...(s.shared && !s.dm && s.threadId ? ['--reply-in-thread'] : []),
    ...(s.shared
      ? groupCard(body, 'Agento · K-' + c.id)
      : ['--text', body, ...(s.dm ? [] : ['--reply-in-thread'])]),
  ]);
}
export class Feishu {
  constructor(b, agent, personal = false, shareId = '') {
    this.shareId = shareId;
    this.personal = personal;
    this.agent = agent;
    this.b = b;
    this.restart();
  }
  stop() {
    this.life?.abort();
    clearTimeout(this.retry);
    clearInterval(this.pump);
  }
  updateBot(cfg) {
    const live = this.liveBot;
    if (
      !live ||
      !cfg.enabled ||
      live.profile !== cfg.profile ||
      live.account !== cfg.account ||
      live.dm !== cfg.dm
    ) {
      this.restart();
      return;
    }
    // The event listener and outbox both read this object. Editing group
    // filters in place keeps active shared chats and their replies alive.
    Object.assign(live, cfg);
  }
  restart() {
    this.stop();
    if (!this.personal) recoverShared(this.b, this.shareId);
    this.sync = null;
    this.refreshTask = null;
    this.linkTask = null;
    this.catalog = null;
    const cfg = this.personal ? this.b.setting('inbox') : this.b.bot(this.shareId);
    this.liveBot = !this.personal && cfg.enabled ? cfg : null;
    this.status = {};
    if (!cfg.enabled) return;
    this.life = new AbortController();
    const signal = this.life.signal;
    const invoke = async (args, activeReply) => {
      signal.throwIfAborted();
      if (
        this.personal &&
        (['+complete', '+reopen', '+messages-reply', 'POST'].includes(args[1]) ||
          ['create', 'patch'].includes(args[2]))
      ) {
        await check();
        if (
          activeReply.kind === 'comment' &&
          (!this.b.card(activeReply.card).stageComments ||
            this.b.q(
              'SELECT id FROM sends WHERE kind=? AND card=? ORDER BY id DESC LIMIT 1',
              'comment',
              activeReply.card,
            )[0]?.id !== activeReply.id)
        )
          throw Error('阶段评论已变更');
        const from = this.b.card(activeReply.card).creation?.from;
        if (args[2] === 'create' && from && this.b.card(from).stage !== 'done') throw Error('原任务已重开');
        if (args[1] === '+messages-reply' && this.b.card(activeReply.card).stage !== 'done')
          throw Error('任务已重开');
      }
      if (activeReply && args[1] === '+messages-reply' && !this.b.card(activeReply.card).replySource)
        throw Error('回执已关闭');
      if (
        activeReply &&
        (['+complete', '+reopen'].includes(args[1]) || args[2] === 'patch') &&
        (this.b.card(activeReply.card).syncTask === false ||
          !this.b.q(
            "SELECT 1 FROM sends WHERE id=? AND status='sending' AND NOT EXISTS (SELECT 1 FROM sends WHERE card=? AND kind='task' AND id>?)",
            activeReply.id,
            activeReply.card,
            activeReply.id,
          ).length)
      )
        throw Error('同步已关闭');
      const result = await call(cfg.profile, args, signal);
      signal.throwIfAborted();
      if (this.personal && args[1] === '+messages-search') await check();
      return result;
    };
    const check = async () => {
      const id = await identity(cfg.profile, signal);
      signal.throwIfAborted();
      if (this.personal) {
        if (id.account !== cfg.account || !hasAccess(id, cfg)) throw Error('请重新授权个人收件箱');
      } else {
        if (
          cfg.appAccount
            ? id.appAccount !== cfg.appAccount
            : id.account !== cfg.account && id.appAccount !== cfg.account
        )
          throw Error('飞书应用变化，请重新连接');
        if (!cfg.appAccount) {
          cfg.appAccount = id.appAccount;
          this.b.set(this.shareId ? 'feishu:' + this.shareId : 'feishu', cfg);
        }
      }
      return id.user;
    };
    const status = this.status;

    if (!this.personal && (cfg.dm || cfg.groups.length)) {
      const accept = shareInbox(this.b, cfg, {
        agent: this.agent,
        signal,
        invoke,
        check,
        status,
      });
      const share = this.b.sharing(this.shareId);
      const collect = (m) => receive(this.b, cfg, m);
      const routeGroup =
        share.enabled &&
        share.groupMentions &&
        cfg.dm &&
        cfg.account === share.account &&
        cfg.profile === share.profile
          ? groupRouter({
              signal,
              status,
              invoke,
              accept,
              collect,
              resolveBot: async () => {
                const id = await identity(cfg.profile, signal, true);
                if (id.appAccount !== cfg.appAccount) throw Error('机器人身份已变化');
                return id.botId;
              },
            })
          : collect;
      let failures = 0;
      const listen = async () => {
        status.message = '连接中';
        try {
          await check();
          const child = spawn(
            'lark-cli',
            [...options(cfg.profile), 'event', 'consume', 'im.message.receive_v1', '--as', 'bot'],
            { env, signal, stdio: ['pipe', 'pipe', 'pipe'] },
          );
          child.on('spawn', () => {
            status.message = '监听已启动';
          });
          child.on('error', () => {
            status.message = '启动失败';
          });
          const lines = createInterface({ input: child.stdout });
          lines.on('line', (line) => {
            if (signal.aborted) return;
            try {
              const m = JSON.parse(line);
              if (m.chat_type === 'group') routeGroup(m);
              else if (!accept(m)) collect(m);
              status.message = '监听中';
              failures = 0;
            } catch {
              status.message = '消息解析异常';
            }
          });
          child.stderr.on('data', (buf) => {
            if (/ready/i.test(String(buf))) status.message = '监听中';
            if (/dropped/i.test(String(buf))) status.message = '可能漏收消息';
          });
          child.on('close', () => {
            if (!signal.aborted) {
              status.message = '已断开，重连中';
              this.retry = setTimeout(listen, Math.min(60000, 3000 * 2 ** failures++));
            }
          });
        } catch (e) {
          status.message = e.message;
          if (!signal.aborted) this.retry = setTimeout(listen, 60000);
        }
      };
      void listen();
    }
    let taskSync = false,
      creating = false;
    if (this.personal) {
      if (cfg.tasks && cfg.writeTasks)
        this.catalog = async ({ account, list, mapping }) => {
          if (account !== cfg.account) throw Error('飞书账号已变化');
          await check();
          const lists = await catalog(invoke);
          if (!list) return lists;
          const found = lists.find((l) => l.id === list);
          if (!found) throw Error('该清单已归档或不可用');
          const fields = await catalog(invoke, list);
          if (mapping) {
            await check();
            this.b.saveMapping(cfg, validateMapping(found, fields, mapping));
          }
          return { list: found, fields, mapping: this.b.setting(mappingKey(cfg, list)) };
        };
      // Link a Feishu task assigned to the owner to an existing card.
      if (cfg.tasks)
        this.linkTask = async ({ id, guid }) => {
          const task = await getTask(invoke, guid, await check());
          this.b.tx(() => {
            const c = this.b.card(id);
            const key = cfg.account + '/task/' + task.guid;
            if (linkedTask(c)?.key === key) return;
            if (linkedTask(c) || c.creation) throw Error('该任务已关联其他飞书任务');
            const prior = this.b.q(
              "SELECT id FROM cards WHERE origin=? OR json_extract(body,'$.feishuTask.key')=?",
              key,
              key,
            )[0];
            if (prior) throw Error('该飞书任务已在 K-' + prior.id);
            c.feishuTask = {
              kind: 'task',
              profile: cfg.profile,
              account: cfg.account,
              key,
              guid: task.guid,
              url: task.url,
              summary: task.summary,
              creator: task.creator?.id,
              lists: taskLists(task),
              ...taskDetails(task),
              done: finished(task),
              name: '飞书任务',
            };
            this.b.save(c, '已关联飞书任务 · ' + String(task.summary || '').slice(0, 40));
          });
        };
      if (cfg.tasks)
        this.refreshTask = async ({ id, rev }) => {
          const current = this.b.card(id, rev),
            t = linkedTask(current);
          if (!t || t.account !== cfg.account || t.profile !== cfg.profile) throw Error('飞书任务来源已变更');
          const task = await getTask(invoke, t.guid, await check());
          this.b.card(id, rev);
          this.b.tx(() => importTask(this.b, cfg, task, current));
          await syncComments(this.b, cfg, invoke, new Set([t.guid]));
          return this.b.card(id);
        };
      const labels = { tasks: '任务', mentions: '@ 我', privateChats: '私聊' };
      const errors = new Map();
      this.sync = startInboxPolling(cfg, signal, async (keys) => {
        status.inbox = '同步中';
        try {
          const user = await check();
          for (const key of keys) {
            if (signal.aborted) return;
            try {
              if (key === 'tasks') {
                if (creating) continue;
                taskSync = true;
                try {
                  await syncTasks(this.b, cfg, invoke, user);
                } finally {
                  taskSync = false;
                }
              } else await syncMessages(this.b, cfg, invoke, user, key);
              errors.delete(key);
            } catch (e) {
              errors.set(key, labels[key] + '同步失败 · ' + e.message);
            }
          }
          status.inbox =
            [...errors.values()].join('，') || '已同步 · ' + new Date().toTimeString().slice(0, 5);
        } catch (e) {
          status.inbox = e.message;
        }
      });
    }
    let busy = false;
    this.pump = setInterval(async () => {
      if (busy) return;
      const item = nextSend(this.b, this.personal, this.shareId);
      if (!item || (item.kind === 'create' && taskSync)) return;
      creating = item.kind === 'create';
      busy = true;
      this.b.run("UPDATE sends SET status='sending' WHERE id=?", item.id);
      let error = '';
      try {
        const user = await check();
        const latest = this.b.q(
          'SELECT id FROM sends WHERE card=? AND kind=? ORDER BY id DESC LIMIT 1',
          item.card,
          item.kind,
        )[0];
        if (latest.id === item.id) await send(this.b, cfg, item, (args) => invoke(args, item), user);
        else {
          this.b.run("UPDATE sends SET status='superseded' WHERE id=?", item.id);
          return;
        }
      } catch (e) {
        error = e.message;
      } finally {
        creating = false;
        busy = false;
      }
      if (signal.aborted) return;
      this.b.tx(() => {
        if (
          item.kind === 'task' &&
          this.b.q("SELECT 1 FROM sends WHERE card=? AND kind='task' AND id>?", item.card, item.id).length
        ) {
          this.b.run("UPDATE sends SET status='superseded' WHERE id=?", item.id);
          return;
        }
        this.b.run('UPDATE sends SET status=?,error=? WHERE id=?', error ? 'error' : 'sent', error, item.id);
        this.b.note(
          item.card,
          error ? '回写失败 · ' + error : item.kind === 'comment' ? '已发布飞书阶段评论' : '已回写飞书',
        );
      });
    }, 2200);
  }
}

export function nextSend(b, personal, shareId = '') {
  return personal
    ? b.q(
        "SELECT * FROM sends WHERE status='waiting' AND kind IN ('create','task','personal','comment') ORDER BY id LIMIT 1",
      )[0]
    : b.q(
        `SELECT sends.* FROM sends JOIN cards ON cards.id=sends.card WHERE status='waiting' AND kind='message'
      AND coalesce(json_extract(cards.body,'$.source.shareId'),'')=? ORDER BY sends.id LIMIT 1`,
        shareId,
      )[0];
}

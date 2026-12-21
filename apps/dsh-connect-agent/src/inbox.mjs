// Login requests are derived on the host. Never accept raw scopes from a client.
export function inboxScopes(cfg) {
  const scopes = [];
  if (cfg.tasks) scopes.push(cfg.writeTasks ? 'task:task:write' : 'task:task:read');
  if (cfg.tasks && cfg.writeTasks && cfg.taskLists) scopes.push('task:tasklist:read','task:custom_field:read');
  if (cfg.tasks && cfg.readComments)
    scopes.push(cfg.writeComments ? 'task:comment:write' : 'task:comment:read');
  if (cfg.mentions || cfg.privateChats) scopes.push('search:message');
  if (cfg.mentions) scopes.push('im:message.group_msg:get_as_user');
  if (cfg.privateChats) scopes.push('im:message.p2p_msg:get_as_user');
  if ((cfg.mentions || cfg.privateChats) && cfg.replyDone) scopes.push('im:message.send_as_user');
  return scopes;
}

export function hasAccess(id, cfg) {
  const scopes = new Set((id.scope || '').split(/[ ,]+/));
  return (
    !!id.user &&
    id.available &&
    inboxScopes(cfg).every(
      (s) =>
        scopes.has(s) ||
        (['task:tasklist:read','task:custom_field:read'].includes(s) && scopes.has(s.replace(':read',':write'))) ||
        (s === 'task:comment:read' && scopes.has('task:comment:write')) ||
        (s === 'task:task:read' && scopes.has('task:task:write')) ||
        (s === 'task:task:write' && scopes.has('task:task:read') && scopes.has('task:task:writeonly')) ||
        (s.endsWith(':get_as_user') && scopes.has('im:message:readonly')),
    )
  );
}

export function inboxSettings(input, profile) {
  const cfg = {
    profile,
    enabled: !!input.enabled,
    tasks: !!input.tasks,
    mentions: !!input.mentions,
    privateChats: !!input.privateChats,
    writeTasks: !!(input.tasks && input.writeTasks),
    ...(input.writeTasks && input.tasks && input.taskLists && {taskLists:true}),
    ...(input.tasks && input.readComments && { readComments: true, writeComments: !!input.writeComments }),
    ...((input.mentions || input.privateChats) && { replyDone: !!input.replyDone }),
  };
  if (cfg.enabled && !inboxScopes(cfg).length) throw Error('请至少选择一项个人收件内容');
  return cfg;
}

// Independent checkpoints keep a failed search from advancing the other stream.
// A short overlap handles delayed indexing; the unique origin key deduplicates hits.
export function saveInbox(b, cfg, now = Date.now()) {
  const prior = b.setting('inbox');
  for (const key of ['mentions', 'privateChats']) {
    if (!cfg.enabled || !cfg[key]) continue;
    if (prior.enabled && prior.account === cfg.account && prior[key]) continue;
    b.set('cursor:' + key, { since: now, through: now });
  }
  b.set('inbox', cfg);
  b.run(
    "UPDATE sends SET status='check', error='个人设置已修改，请核对回写' WHERE kind IN ('task','personal','create','comment') AND status IN ('waiting','sending')",
  );
}

export async function syncMessages(b, cfg, invoke, user, key, now = Date.now()) {
  const dm = key === 'privateChats';
  if (!cfg.enabled || !cfg[key] || !user || (!dm && key !== 'mentions')) return;
  const cursor = b.setting('cursor:' + key);
  const start = Math.max(cursor.since, cursor.through - 5 * 60000);
  if (!Number.isFinite(start) || now <= start) return;
  const args = [
    'im',
    '+messages-search',
    '--as',
    'user',
    '--chat-type',
    dm ? 'p2p' : 'group',
    ...(!dm ? ['--is-at-me'] : []),
    '--sender-type',
    'user',
    '--start',
    new Date(start).toISOString(),
    '--end',
    new Date(now).toISOString(),
    '--page-size',
    '50',
    '--format',
    'json',
  ];
  const seen = new Set();
  let token;
  do {
    const page = await invoke(token ? [...args, '--page-token', token] : args);
    if (!Array.isArray(page.messages)) throw Error('无法读取消息详情，请检查飞书消息读取权限');
    if (page.messages.length)
      b.tx(() => {
        for (const m of page.messages) {
          const sender = m.sender?.id;
          if (
            !/^ou_[\w-]+$/.test(sender) ||
            sender === user ||
            (m.sender.sender_type && m.sender.sender_type !== 'user') ||
            !/^om_[\w-]+$/.test(m.message_id) ||
            !/^oc_[\w-]+$/.test(m.chat_id) ||
            m.deleted ||
            typeof m.content !== 'string' ||
            !m.content.trim()
          )
            continue;
          if (
            dm
              ? m.chat_type && m.chat_type !== 'p2p'
              : m.chat_type === 'p2p' || !m.mentions?.some((a) => a.id === user)
          )
            continue;
          const body = m.content.trim(),
            title = body.split('\n')[0].slice(0, 85).trim();
          b.add(title, body.slice(title.length).trim().slice(0, 12000), {
            kind: 'personal',
            sender,
            account: cfg.account,
            profile: cfg.profile,
            key: cfg.account + '/im/' + m.message_id,
            message: m.message_id,
            chat: m.chat_id,
            dm,
            name:
              (dm ? '私聊' : '@ 我') +
              (m.sender.name ? ' · ' + m.sender.name : '') +
              (!dm && m.chat_name ? ' · ' + m.chat_name : ''),
            url:
              m.message_app_link ||
              'https://applink.feishu.cn/client/chat/open?openChatId=' + encodeURIComponent(m.chat_id),
          });
        }
      });
    token = page.has_more && page.page_token;
    if (page.has_more && (!token || seen.has(token))) throw Error('飞书消息分页异常');
    seen.add(token);
  } while (token);
  b.set('cursor:' + key, { since: cursor.since, through: now });
}

// Split 0.1.1's combined source without opting existing users into message search.
export function migrateInbox(b) {
  const cfg = b.setting('feishu');
  if (!cfg.tasks || b.setting('inbox').profile !== undefined) return;
  b.tx(() => {
    b.set('inbox', { ...inboxSettings(cfg, cfg.profile), account: cfg.account });
    b.set('feishu', {
      ...cfg,
      tasks: false,
      writeTasks: false,
      enabled: !!(cfg.enabled && (cfg.dm || cfg.groups?.length)),
    });
  });
}

// Coalesce a missed private-chat check into the next idle tick. Manual
// refreshes run all enabled sources without shifting the regular schedule.
export function startInboxPolling(cfg, signal, run) {
  const fast = ['tasks', 'mentions'].filter((key) => cfg[key]);
  const all = cfg.privateChats ? [...fast, 'privateChats'] : fast;
  let syncing = false;
  let privateDue = false;
  const sync = async (full = true) => {
    if (syncing || signal.aborted) return;
    if (full) privateDue = false;
    syncing = true;
    try {
      await run(full ? all : fast);
    } finally {
      syncing = false;
    }
  };
  let tick = 0;
  const timer = setInterval(
    () => {
      if (!fast.length || ++tick % 2 === 0) privateDue = true;
      void sync(privateDue);
    },
    fast.length ? 60_000 : 120_000,
  );
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  void sync();
  return () => sync();
}

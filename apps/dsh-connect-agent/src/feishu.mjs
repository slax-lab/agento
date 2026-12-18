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
    if (e.code === 'ENOENT') throw Error('未找到 lark-cli，请安装后重启 DSH');
    throw Error('飞书请求失败，请检查 CLI 登录、身份及应用权限');
  }
  if (result.ok === false || result.code) throw Error('飞书拒绝请求，请检查授权');
  return result.data ?? result;
}
export async function identity(profile, signal, verify = false) {
  const auth = await call(profile, ['auth', 'status', '--json', ...(verify ? ['--verify'] : [])], signal);
  if (verify && auth.identities?.bot?.verified !== true)
    throw Error('机器人验证失败，请检查应用凭据、网络与机器人能力');
  if (!auth.appId) throw Error('请先配置飞书 CLI');
  const user = auth.userOpenId || auth.identities?.user?.openId;
  return {
    account: createHash('sha256')
      .update(JSON.stringify([auth.appId, user]))
      .digest('hex'),
    user,
    appId: auth.appId,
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
  if (dm && board.q('SELECT id FROM shared_events WHERE id=?', cfg.account + '/im/' + m.message_id).length)
    return;
  const group = m.chat_type === 'group' && matches(cfg, m.chat_id, m.content);
  if (!(dm && cfg.dm) && !group) return;
  const src = {
    kind: 'message',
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
    const c = board.add(title, body.slice(title.length).trim().slice(0, 12000), src);
    if (c) board.notify(c, 'inbox');
  });
}
const finished = (t) => Number(t.completed_at) > 0 || t.status === 'done';
export function importTask(b, cfg, task, existing) {
  if (!task.guid || !task.summary?.trim()) return;
  const done = finished(task);
  if (!existing) {
    if (done) return;
    return b.add(task.summary.trim().slice(0, 180), String(task.description || '').slice(0, 12000), {
      profile: cfg.profile,
      account: cfg.account,
      kind: 'task',
      key: cfg.account + '/task/' + task.guid,
      guid: task.guid,
      name: '飞书任务',
      url: task.url,
      done: false,
      summary: task.summary,
    });
  }
  const c = b.card(existing.id),
    s = c.source;
  if (s.guid !== task.guid || s.account !== cfg.account) return;
  if (s.summary !== task.summary) {
    if (c.title === s.summary?.trim().slice(0, 180)) c.title = task.summary.trim().slice(0, 180);
    s.summary = task.summary;
    b.save(c, '飞书标题变更');
  }
  if (s.done !== done) {
    s.done = done;
    b.save(c, done ? '飞书已完成' : '飞书已重开');
    if (c.run?.live) {
      b.note(c.id, '执行中，请确认外部状态');
      return;
    }
    b.move(c, done ? 'done' : 'todo', true);
  }
}
const taskGet = (guid) => [
  'task',
  'tasks',
  'get',
  '--as',
  'user',
  '--params',
  JSON.stringify({ task_guid: guid }),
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
  const known = new Map(
    b
      .list()
      .filter((c) => c.source?.kind === 'task' && c.source.account === cfg.account)
      .map((c) => [c.source.guid, c]),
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
      JSON.stringify({ type: 'my_tasks', page_size: 50, completed: false, page_token: token }),
    ]);
    if (!Array.isArray(data.items) && data.items != null) throw Error('任务列表返回异常');
    b.tx(() => {
      for (const t of data.items || []) {
        if (t.members?.length && !t.members.some((m) => m.role === 'assignee' && m.id === user)) continue;
        importTask(b, cfg, t, known.get(t.guid));
        known.delete(t.guid);
      }
    });
    token = data.has_more && data.page_token;
  } while (token);
  let skipped = 0;
  for (const [guid, c] of known) {
    if (c.source.done) continue;
    try {
      const task = await getTask(invoke, guid, user);
      b.tx(() => importTask(b, cfg, task, c));
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      skipped++;
    }
  }
  if (skipped) throw Error(skipped + ' 条任务已转派或无法读取');
}
export async function send(b, cfg, item, invoke, user) {
  const c = b.card(item.card),
    s = c.source;
  if (!cfg.enabled || cfg.account !== s.account || cfg.profile !== s.profile) throw Error('飞书连接已变化');
  if (s.shared) {
    const share = b.setting('sharing');
    if (!share.enabled || share.binding !== s.binding || !share.members.some((m) => m.id === s.sender))
      throw Error('共享授权已变化');
  }
  if (item.kind === 'task') {
    if (!cfg.writeTasks) throw Error('任务回写已关闭');
    const task = await getTask(invoke, s.guid, user);
    const done = item.stage === 'done';
    if ((b.card(c.id).stage === 'done') !== done) throw Error('任务已变更，请核对状态');
    if (finished(task) !== done) {
      if (task.custom_complete || task.members.filter((m) => m.role === 'assignee').length > 1)
        throw Error('请在飞书确认多人或自定义任务');
      await invoke(['task', done ? '+complete' : '+reopen', '--as', 'user', '--task-id', s.guid]);
    }
    b.tx(() => {
      const fresh = b.card(c.id);
      fresh.source.done = done;
      b.save(fresh);
    });
    return;
  }
  if (item.stage === 'waiting' ? c.run?.status !== '待回答' : item.stage !== c.stage)
    throw Error('进度已变更，请核对状态');
  if (!cfg.feedback || !(s.dm ? cfg.dm : cfg.groups.some((g) => g.id === s.chat)))
    throw Error('未启用该会话的回执');
  if (!s.dm && ['inbox', 'done'].includes(item.stage)) {
    const emoji = item.stage === 'done' ? 'OK' : 'THUMBSUP';
    const data = await invoke([
      'im',
      'reactions',
      'create',
      '--as',
      'bot',
      '--params',
      JSON.stringify({ message_id: s.message }),
      '--data',
      JSON.stringify({ reaction_type: { emoji_type: emoji } }),
    ]);
    if (data.reaction_id) {
      const previous = c.source.reaction;
      b.tx(() => {
        const fresh = b.card(c.id);
        fresh.source.reaction = data.reaction_id;
        b.save(fresh);
      });
      if (previous && previous !== data.reaction_id)
        await invoke([
          'im',
          'reactions',
          'delete',
          '--as',
          'bot',
          '--params',
          JSON.stringify({ message_id: s.message, reaction_id: previous }),
        ]);
    }
    return;
  }
  const status = item.stage === 'waiting' ? '需要补充信息' : labels[stages.indexOf(item.stage)];
  await invoke([
    'im',
    '+messages-reply',
    '--as',
    'bot',
    '--message-id',
    s.message,
    '--idempotency-key',
    item.nonce,
    '--text',
    'K-' + c.id + ' · ' + status,
    ...(s.dm ? [] : ['--reply-in-thread']),
  ]);
}
export class Feishu {
  constructor(b, agent) {
    this.agent = agent;
    this.b = b;
    this.restart();
  }
  stop() {
    this.life?.abort();
    clearTimeout(this.retry);
    clearInterval(this.poll);
    clearInterval(this.pump);
  }
  restart() {
    this.stop();
    recoverShared(this.b);
    this.sync = null;
    const cfg = this.b.setting('feishu');
    this.status = {};
    if (!cfg.enabled) return;
    this.life = new AbortController();
    const signal = this.life.signal;
    const invoke = async (args) => {
      signal.throwIfAborted();
      const result = await call(cfg.profile, args, signal);
      signal.throwIfAborted();
      return result;
    };
    const check = async () => {
      const id = await identity(cfg.profile, signal);
      signal.throwIfAborted();
      if (id.account !== cfg.account) throw Error('飞书身份变化，请重新连接');
      return id.user;
    };
    const status = this.status;
    const accept = shareInbox(this.b, cfg, { agent: this.agent, signal, invoke, check, status });

    if (cfg.dm || cfg.groups.length) {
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
              if (!accept(m)) receive(this.b, cfg, m);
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
    let syncing = false;
    this.sync = async () => {
      if (!cfg.tasks || syncing || signal.aborted) return;
      syncing = true;
      status.task = '同步中';
      try {
        await syncTasks(this.b, cfg, invoke, await check());
        status.task = '已同步 · ' + new Date().toTimeString().slice(0, 5);
      } catch (e) {
        status.task = e.message;
      } finally {
        syncing = false;
      }
    };
    if (cfg.tasks) {
      void this.sync();
      this.poll = setInterval(this.sync, 120000);
    }
    let busy = false;
    this.pump = setInterval(async () => {
      if (busy) return;
      const item = this.b.q("SELECT * FROM sends WHERE status='waiting' ORDER BY id LIMIT 1")[0];
      if (!item) return;
      busy = true;
      this.b.run("UPDATE sends SET status='sending' WHERE id=?", item.id);
      let error = '';
      try {
        const user = await check();
        const latest = this.b.q('SELECT id FROM sends WHERE card=? ORDER BY id DESC LIMIT 1', item.card)[0];
        if (latest.id === item.id) await send(this.b, cfg, item, invoke, user);
        else {
          this.b.run("UPDATE sends SET status='superseded' WHERE id=?", item.id);
          return;
        }
      } catch (e) {
        error = e.message;
      } finally {
        busy = false;
      }
      if (signal.aborted) return;
      this.b.tx(() => {
        this.b.run('UPDATE sends SET status=?,error=? WHERE id=?', error ? 'error' : 'sent', error, item.id);
        this.b.note(item.card, error ? '回写失败 · ' + error : '已回写飞书');
      });
    }, 2200);
  }
}

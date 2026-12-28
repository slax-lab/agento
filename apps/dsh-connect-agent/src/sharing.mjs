import { quotedMessage, withQuote } from './quoted-message.mjs';
import { botReply } from './bot-reply.mjs';
import { memberFor, sharedSource } from './permissions.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { clean, taskText } from './store.mjs';
import { stages, labels } from './stages.mjs';
import { autoLink } from './watching.mjs';

export function isolatedAgent(agent) {
  if (!agent) throw Error('请启用支持共享的 Agento 插件');
  if (!agent.isolatedChat) throw Error('请将 dsh-agent-connect 更新至 0.4.99 或更高版本以隔离共享对话');
  return agent;
}

// Keep retired checkouts reserved after a reset or a permission change.
export function reserve(b, config, { sessionId, cwd }, previous, channel) {
  const sessionOnly = !!channel && config.sessionOnly;
  if (!sessionId || !cwd?.startsWith('/') || (cwd === config.cwd) !== !!sessionOnly)
    throw Error('未确认共享会话目录');
  if (previous) {
    if (previous.sessionId !== sessionId || previous.cwd !== cwd) throw Error('原共享会话已变更');
    return;
  }
  if (
    b.q(
      'SELECT session FROM shared_chats WHERE session=? UNION SELECT session FROM shared_checkouts WHERE session=?',
      sessionId,
      sessionId,
    ).length
  )
    throw Error('共享会话已被使用');
  if (sessionOnly)
    return b.run(
      'INSERT INTO shared_chats(session,device,cwd,channel) VALUES(?,?,?,?)',
      sessionId,
      config.deviceId,
      cwd,
      channel,
    );
  b.run('INSERT INTO shared_checkouts(device,cwd,session) VALUES(?,?,?)', config.deviceId, cwd, sessionId);
}

const grants = ['chat', 'create', 'assign', 'execute', 'check'];
export async function configure(b, input, agent, fs = b.bot(), id = '') {
  const prior = b.sharing(id);
  if (input.revision !== prior.revision) throw Error('共享设置已更新，请重新打开');
  const revision = randomUUID();
  if (!input.enabled) return { ...prior, enabled: false, revision };

  if (!fs.enabled || !fs.dm || !fs.account) throw Error('请先在飞书数据源中启用机器人私信');
  isolatedAgent(agent);
  const rights = (list) => grants.filter((k) => Array.isArray(list) && list.includes(k));
  const defaults = rights(input.defaults);
  const members = (input.members || []).map((m) => {
    const id = clean(m.id, 110);
    if (!/^ou_[\w-]+$/.test(id)) throw Error('请填写飞书成员 Open ID（ou_ 开头）');
    const allow = rights(m.allow);
    return { id, allow, name: m.name ? clean(m.name, 48) : '' };
  });
  if (!defaults.length && !members.some((m) => m.allow.length)) throw Error('请配置全局权限或授权至少一人');
  if (members.length > 100 || new Set(members.map((m) => m.id)).size !== members.length)
    throw Error('个人例外最多 100 人，Open ID 不可重复');
  // Pin the device's advertised mode when creating a share. Never raise an
  // existing share's permissions on upgrade, partial update or reconnect.
  let runtimePermission = input.runtimePermission ?? prior.runtimePermission;
  if (!prior.account && input.runtimePermission === undefined && agent.runtimePermissions) {
    runtimePermission = (await agent.options(input, false)).preferredPermission;
    if (!runtimePermission) throw Error('请选择设备支持的运行权限');
  }
  if (runtimePermission && !agent.runtimePermissions)
    throw Error('请更新 Agento 连接至 0.4.121 以设置运行权限');
  const config = {
    enabled: true,
    ...(id ? { id } : prior.instance ? { instance: prior.instance } : {}),
    revision,
    account: fs.account,
    profile: fs.profile,
    members,
    defaults,
    ...(runtimePermission && { runtimePermission: clean(runtimePermission, 100) }),
    stream: input.stream !== false,
    reaction: input.reaction !== false,
    groupMentions: input.groupMentions === true,
    directRun: input.directRun === true,
    sessionOnly: true,
    deviceId: clean(input.deviceId, 512),
    cwd: clean(input.cwd, 4096),
    ...(input.additionalDirs?.length && { additionalDirs: input.additionalDirs.map((p) => clean(p, 4096)) }),
    model: clean(input.model, 200),
    skill: input.skill?.trim() ? clean(input.skill) : '',
    path: input.skill?.trim() && input.path ? clean(input.path, 4096) : '',
    prompt: input.prompt?.trim() ? clean(input.prompt, 6000) : '',
  };
  if (config.additionalDirs && !agent.multiProject) throw Error('请更新 Agento 连接以使用多项目工作区');
  if (config.sessionOnly && !agent.sessionOnly)
    throw Error('请将 dsh-agent-connect 更新到 0.4.100 支持独立会话');
  const { device } = await agent.validate(config, false);
  if (defaults.includes('execute') || members.some((m) => m.allow.includes('execute')))
    await agent.validate(config, true, undefined, false);
  config.label = device.label;
  const binding = (sessionOnly) =>
    JSON.stringify([
      ...(id ? [id] : prior.instance ? [prior.instance] : []),
      fs.account,
      fs.profile,
      config.deviceId,
      config.cwd,
      ...(config.additionalDirs ? [config.additionalDirs] : []),
      config.skill,
      config.path,
      config.model,
      ...(sessionOnly ? ['session'] : []),
      ...(config.runtimePermission ? [config.runtimePermission] : []),
    ]);
  // Changing the checkout preference must not detach the owner's existing cards.
  config.binding = prior.binding === binding(false) ? prior.binding : binding(true);
  if (b.sharing(id).revision !== prior.revision) throw Error('配置已变化，请重新打开');
  if ([defaults, ...members.map((m) => m.allow)].some((list) => list.some((k) => k !== 'chat'))) {
    if (!agent.setupTools) throw Error('请更新 Agento 连接至 0.4.122 以使用任务工具');
    await agent.setupTools(device);
  }
  if (b.sharing(id).revision !== prior.revision) throw Error('配置已变化，请重新打开');
  return config;
}
export function assignShared(b, { id, rev }, fromBot = false) {
  b.tx(() => bindShared(b, b.card(id, rev), fromBot));
}
export function bindShared(b, c, fromBot = false) {
  const cfg = b.sharing(c.source?.shareId);
  if (
    !cfg.enabled ||
    !c.source?.shared ||
    (fromBot && (!c.allowDelegation || !memberFor(cfg, c.source.sender)?.allow.includes('assign'))) ||
    !sharedSource(cfg, c.source) ||
    c.run ||
    c.stage === 'done'
  )
    throw Error('任务无法分配到当前共享 Agent');
  c.assignment = cfg.label + (cfg.skill ? ' · ' + cfg.skill : '');
  b.save(c, (fromBot ? '飞书成员指派给 ' : '负责人指派给 ') + c.assignment);
  if (c.stage === 'inbox') b.move(c, 'todo');
}
export function recoverShared(b, id = '') {
  for (const c of b.active())
    if (c.run.shared && (c.source?.shareId || '') === id)
      b.tx(() => {
        c.run.live = false;
        c.run.status = '跟踪已中断，请核对原对话';
        b.save(c, c.run.status);
      });
}

const usage = {
  chat: '直接发消息提问，发「新对话」重置上下文',
  create: '直接说明要创建的任务或待办，以返回的 K-编号为准',
  assign: '指派 K-编号',
  execute: '执行 K-编号',
  check: '勾选 K-编号 第几项 / 取消勾选 K-编号 第几项',
};
const summary = (c) =>
  'K-' +
  c.id +
  ' · ' +
  labels[stages.indexOf(c.stage)] +
  ' · ' +
  c.title +
  (c.run?.status ? ' · ' + c.run.status : '') +
  (c.assignment ? '\n已指派给 ' + c.assignment : '') +
  (c.checks || []).map((x, i) => '\n' + (x.done ? '☑' : '☐') + ' ' + (i + 1) + '. ' + x.title).join('');

const codeKinds = ['review', 'run_code', 'change', 'pull_request'];
export function shareInbox(b, fs, { agent, signal, invoke, check, status }) {
  const cfg = b.sharing(fs.shareId);
  const queues = new Map();
  if (!cfg.enabled || !fs.dm || !fs.enabled || cfg.account !== fs.account || cfg.profile !== fs.profile)
    return () => false;
  const current = () => {
    signal.throwIfAborted();
    if (b.sharing(fs.shareId).revision !== cfg.revision) throw Error('共享已变更');
  };
  // A topic has a shared transcript, never a shared grant. A change of bot,
  // workspace or system instructions starts a fresh conversation.
  const toolsEnabled = [cfg.defaults, ...(cfg.members || []).map((m) => m.allow)].some((a) =>
    a?.some((k) => k !== 'chat'),
  );
  const scope = createHash('sha256')
    .update(JSON.stringify([cfg.id, cfg.binding, cfg.prompt, toolsEnabled]))
    .digest('hex');
  // Members who may run work talk in their own checkout, apart from chat-only
  // members of the same topic.
  const direct = (member) => !!cfg.directRun && member.allow.includes('execute');
  const channelFor = (m, run) =>
    'shared/v2/' +
    JSON.stringify([
      scope,
      m.chat_id,
      ...(m.chat_type === 'group' && m.thread_id ? ['topic', m.thread_id] : [m.chat_type, m.sender_id]),
      ...(run ? ['run'] : []),
    ]);
  async function handle(m, member, output, channel) {
    const allowed = (k) => member.allow.includes(k);
    const input = m.content.trim();
    const denied = '没有此权限。发送「帮助」查看可用操作。';
    const thread = m.chat_type === 'group' && m.thread_id;
    const speaker = {
      openId: member.id,
      name:
        member.name || (typeof m.sender_name === 'string' && m.sender_name.trim().slice(0, 80)) || undefined,
      chat: m.chat_type,
      topic: thread || undefined,
      permissions: member.allow,
    };
    const owned = (c) =>
      c.source?.shared &&
      (c.source.shareId || '') === (cfg.id || '') &&
      c.source.sender === member.id &&
      c.source.binding === cfg.binding &&
      c.source.chat === m.chat_id &&
      (c.source.threadId || '') === (thread || '');
    if (input.length > 6000) return '单条消息最多 6000 字。';
    if (input === '帮助')
      return [
        ...(thread ? ['本话题共用一段对话，权限按发言人分别判断。'] : []),
        '我的任务 / 查看 K-编号',
        ...(direct(member) ? ['直接说明要审查、排查或修改的内容，在独立工作树中处理'] : []),
        ...member.allow.map((k) => usage[k]),
        '负责人在看板中最终验收。',
      ].join('\n');
    if (input === '新对话') {
      if (!allowed('chat')) return denied;
      b.tx(() => [false, true].forEach((run) => b.set(channelFor(m, run), {})));
      return thread ? '本话题已重置，所有成员将共用新对话。' : '下次提问将使用新的独立对话。';
    }
    if (input === '我的任务')
      return b.list().filter(owned).slice(0, 12).map(summary).join('\n\n') || '还没有任务。';
    const operate = (op, kind = undefined) => {
      let c;
      try {
        c = b.card(Number(op[2]));
      } catch {}
      if (!c || !owned(c)) return '未找到你的任务。';
      if (op[1] === '查看') return summary(c);
      if (c.stage === 'done' || c.run?.live) return '任务已完成或正在执行。';
      if (['勾选', '取消勾选'].includes(op[1])) {
        if (!allowed('check')) return denied;
        const item = c.checks?.[Number(op[3]) - 1];
        if (!item) return '请填写要勾选的检查项编号。';
        item.done = op[1] === '勾选';
        b.tx(() => b.save(c, '飞书成员' + op[1] + '第 ' + op[3] + ' 项'));
        return summary(c);
      }
      if (!c.allowDelegation) return '由负责人在看板中决定是否指派。';
      if (op[1] !== '执行') {
        if (!allowed('assign')) return denied;
        assignShared(b, c, true);
        return summary(b.card(c.id)) + (allowed('execute') ? '\n发送「执行 K-' + c.id + '」启动。' : '');
      }
      if (!allowed('execute')) return denied;
      if (!c.assignment || c.stage !== 'todo' || c.run) return '任务尚未指派或已经执行过，请联系负责人。';
      isolatedAgent(agent());
      const worktree = codeKinds.includes(kind) || codeKinds.includes(c.workKind);
      const key = randomUUID();
      b.tx(() => {
        c.run = {
          key,
          shared: true,
          live: true,
          deviceId: cfg.deviceId,
          label: cfg.label,
          model: cfg.model,
          status: '准备执行',
          at: Date.now(),
        };
        b.save(c, '飞书成员发起执行 · ' + (cfg.skill || cfg.model));
      });
      const update = (fn) => {
        const fresh = b.card(c.id);
        if (fresh.run?.key !== key || !fresh.run.live) throw Error('已停止跟踪');
        b.tx(() => fn(fresh));
      };
      const finish = async () => {
        let result;
        try {
          output.partial('K-' + c.id + ' 已开始处理…');
          current();
          if (!b.card(c.id).run?.live) throw Error('已停止跟踪');
          result = await isolatedAgent(agent()).ask({
            config: { ...cfg, sessionOnly: true },
            execute: true,
            worktree,
            speaker,
            cleaned: (note) => {
              current();
              update((t) => {
                t.run.cleanup = note;
                b.save(t, note);
              });
            },
            partial: (text) => output.partial('K-' + c.id + ' · ' + text),
            status: output.status,
            signal: AbortSignal.any([signal, AbortSignal.timeout(3600000)]),
            text: 'K-' + c.id + ' ' + taskText(c, { external: true }).replaceAll('@', '＠'),
            progress: (status) => {
              current();
              update((t) => {
                if (t.run.status !== status) {
                  t.run.status = status;
                  b.save(t, status);
                }
              });
            },
            created: (info) => {
              current();
              update((t) => {
                reserve(
                  b,
                  { ...cfg, sessionOnly: !worktree },
                  info,
                  undefined,
                  worktree ? undefined : 'run/' + key,
                );
                Object.assign(t.run, info, { status: '执行中' });
                b.save(t, '已创建独立执行对话');
              });
            },
          });
        } catch {
          current();
          update((t) => {
            Object.assign(t.run, { status: '请核实执行结果', live: false });
            b.save(t, t.run.status);
          });
          return 'K-' + c.id + ' 未能确认结果，请负责人在看板核对。';
        }
        current();
        update((t) => {
          Object.assign(t.run, { status: 'Agent 已回复', live: false, result: result.slice(0, 12000) });
          t.agentReply = { text: result.slice(0, 12000), at: Date.now(), session: t.run.sessionId };
          b.save(t, 'Agent 已返回结果');
        });
        return (
          'K-' +
          c.id +
          ' 已记录结果，由负责人确认。\n' +
          result +
          (b.card(c.id).run.cleanup ? '\n' + b.card(c.id).run.cleanup : '')
        );
      };
      // A long task should not block progress queries or further discussion.
      return { background: finish() };
    };
    const view = /^查看\s*[Kk]-?(\d{1,10})$/.exec(input);
    if (view) return operate(view);
    if (!member.allow.some((k) => grants.includes(k))) return denied;
    const run = direct(member);
    const history = b.setting(channel);
    const prior =
      history.sessionId &&
      (run
        ? history.cwd !== cfg.cwd &&
          b.q(
            'SELECT 1 FROM shared_checkouts WHERE device=? AND cwd=? AND session=?',
            cfg.deviceId,
            history.cwd,
            history.sessionId,
          ).length
        : history.cwd === cfg.cwd &&
          b.q(
            'SELECT 1 FROM shared_chats WHERE device=? AND cwd=? AND session=? AND channel=?',
            cfg.deviceId,
            history.cwd,
            history.sessionId,
            channel,
          ).length)
        ? history
        : undefined;
    const quote = await quotedMessage(m, invoke, signal);
    current();
    if (quote === null)
      return '无法读取引用原文，可能已撤回、格式不支持或机器人没有权限。请把原文粘贴到消息里再发一次。';
    const tool = (args) => {
      current();
      if (!['assign', 'execute', 'check', 'uncheck', 'create_task', 'create_todo'].includes(args.action))
        return denied;
      const op = { assign: '指派', execute: '执行', check: '勾选', uncheck: '取消勾选' }[args.action];
      if (op) return operate([null, op, args.taskId, args.item], args.kind);
      if (!allowed('create') || !['create_task', 'create_todo'].includes(args.action)) return denied;
      const title = clean(args.title);
      const message = m.message_id;
      const source = {
        kind: 'message',
        shared: true,
        ...(cfg.id ? { shareId: cfg.id } : {}),
        binding: cfg.binding,
        sender: member.id,
        account: fs.account,
        profile: fs.profile,
        dm: m.chat_type === 'p2p',
        name: [
          cfg.name,
          m.chat_type === 'group' ? '群 @ · ' + (member.name || '共享 Agent') : member.name || '飞书同事',
        ]
          .filter(Boolean)
          .join(' · '),
        chat: m.chat_id,
        ...(thread && { threadId: thread }),
        message,
        key: fs.account + '/im/' + message,
      };
      const card = b.tx(() => {
        const checks = (args.checks || '')
          .split('\n')
          .filter((x) => x.trim())
          .slice(0, 30)
          .map((x) => ({ title: clean(x, 120) }));
        const detail = [
          args.description,
          input !== title && input !== args.description && '飞书原文\n' + input,
        ]
          .filter(Boolean)
          .join('\n\n');
        const c = b.add(title, withQuote(detail, quote).trim().slice(0, 12000), source);
        if (!c) throw Error('重复任务');
        c.checks = checks;
        c.chatId = b.setting(channel).sessionId;
        if (codeKinds.includes(args.kind)) c.workKind = args.kind;
        b.save(c, args.action === 'create_todo' ? 'Agent 创建待办' : 'Agent 创建任务');
        return c;
      });
      return '已创建 ' + summary(card) + '\n已进入负责人的收件箱。';
    };
    output.thinking();
    let receipt;
    const answer = await isolatedAgent(agent()).ask({
      config: { ...cfg, sessionOnly: true },
      previous: prior?.sessionId,
      previousCwd: prior?.cwd,
      previousAdditionalDirs: prior?.additionalDirs,
      execute: false,
      worktree: run,
      speaker,
      tool: member.allow.some((k) => k !== 'chat')
        ? (args) => {
            receipt = tool(args);
          }
        : undefined,
      text: withQuote(input, quote),
      partial: allowed('chat') ? output.partial : undefined,
      status: allowed('chat') ? output.status : undefined,
      signal: AbortSignal.any([signal, AbortSignal.timeout(run ? 3600000 : 600000)]),
      created: ({ sessionId, cwd, additionalDirs }) => {
        current();
        b.tx(() => {
          reserve(b, { ...cfg, sessionOnly: !run }, { sessionId, cwd }, prior, run ? undefined : channel);
          b.set(channel, { sessionId, cwd, additionalDirs });
          if (!prior) autoLink(b, { m, text: withQuote(input, quote), sessionId, cwd, cfg });
        });
      },
    });
    current();
    return receipt ?? (allowed('chat') ? answer : denied);
  }
  return (m) => {
    const group = m.chat_type === 'group';
    if (group ? !cfg.groupMentions || !m.verifiedMention : m.chat_type !== 'p2p') return false;
    const member = memberFor(cfg, m.sender_id);
    if (
      !member ||
      (m.sender_type != null && m.sender_type !== 'user') ||
      (m.message_type && !['text', 'post'].includes(m.message_type)) ||
      typeof m.content !== 'string' ||
      !m.content.trim() ||
      (!group && !m.sender_type && /^Agento · |^K-\d+ · /.test(m.content)) ||
      !/^om_[\w-]+$/.test(m.message_id) ||
      !/^oc_[\w-]+$/.test(m.chat_id)
    )
      return true;
    const id = fs.account + '/im/' + m.message_id;
    if (
      b.q('select id from cards where origin=?', id).length ||
      !b.run('INSERT OR IGNORE INTO shared_events VALUES(?,?)', id, Date.now()).changes
    )
      return true;
    const output = botReply({ m, cfg, invoke, check, current, status });
    const keys = [channelFor(m, direct(member))];
    const job = (queues.get(keys[0]) || Promise.resolve())
      .then(async () => {
        await check();
        current();
        await output.start();
        let answer;
        try {
          // A mention outside a topic opens one. That topic keeps this
          // conversation, so a follow-up there queues behind this request.
          const thread = await output.open().catch(() => undefined);
          current();
          const msg = thread ? { ...m, thread_id: thread } : m;
          if (thread) {
            keys.push(channelFor(msg, direct(member)));
            queues.set(keys[1], job);
          }
          answer = await handle(msg, member, output, keys.at(-1));
        } catch {
          current();
          answer = !agent()?.isolatedChat
            ? '请联系负责人更新 Agento 以启用独立会话。'
            : '处理未成功，请联系负责人核对设备与会话，或发送「新对话」。';
        }
        current();
        if (answer?.background) {
          answer.background.then(output.finish).catch(() => {
            if (!signal.aborted) status.sharing = '共享执行已停止或回执失败';
          });
          return;
        }
        await output.finish(answer);
        status.sharing = '已回复';
      })
      .catch(() => {
        if (!signal.aborted) status.sharing = '共享响应失败，请核对配置';
      })
      .finally(() => {
        for (const k of keys) if (queues.get(k) === job) queues.delete(k);
      });
    queues.set(keys[0], job);
    return job;
  };
}

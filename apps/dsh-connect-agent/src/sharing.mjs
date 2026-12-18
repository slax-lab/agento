import { randomUUID } from 'node:crypto';
import { clean, taskText } from './store.mjs';
import { stages, labels } from './stages.mjs';

const grants = ['chat', 'create', 'assign', 'execute', 'check'];
export async function configure(b, input, agent) {
  const prior = b.setting('sharing');
  if (input.revision !== prior.revision) throw Error('共享设置已更新，请重新打开');
  const revision = randomUUID();
  if (!input.enabled) return { ...prior, enabled: false, revision };
  const fs = b.setting('feishu');
  if (!fs.enabled || !fs.dm || !fs.account) throw Error('请先在飞书数据源中启用机器人私信');
  if (!agent) throw Error('请启用支持共享的 Agento 插件');
  const members = (input.members || []).map((m) => {
    const id = clean(m.id, 110);
    if (!/^ou_[\w-]+$/.test(id)) throw Error('请填写飞书成员 Open ID（ou_ 开头）');
    const allow = grants.filter((k) => Array.isArray(m.allow) && m.allow.includes(k));
    if (!allow.length) throw Error('请为每位成员至少选择一项权限');
    return { id, allow, name: m.name ? clean(m.name, 48) : '' };
  });
  if (!members.length || members.length > 100 || new Set(members.map((m) => m.id)).size !== members.length)
    throw Error('请添加 1 至 100 位不重复的成员');
  const config = {
    enabled: true,
    revision,
    account: fs.account,
    profile: fs.profile,
    members,
    deviceId: clean(input.deviceId, 512),
    cwd: clean(input.cwd, 4096),
    model: clean(input.model, 200),
    skill: clean(input.skill),
    path: input.path ? clean(input.path, 4096) : '',
  };
  const { device } = await agent.validate(config, false);
  if (members.some((m) => m.allow.includes('execute'))) await agent.validate(config, true);
  config.label = device.label;
  config.binding = JSON.stringify([
    fs.account,
    fs.profile,
    config.deviceId,
    config.cwd,
    config.skill,
    config.path,
    config.model,
  ]);
  if (
    b.setting('sharing').revision !== prior.revision ||
    JSON.stringify(b.setting('feishu')) !== JSON.stringify(fs)
  )
    throw Error('配置已变化，请重新打开');
  return config;
}
export function assignShared(b, { id, rev }, fromBot = false) {
  b.tx(() => {
    const c = b.card(id, rev),
      cfg = b.setting('sharing');
    if (
      !cfg.enabled ||
      !c.source?.shared ||
      c.source.binding !== cfg.binding ||
      !cfg.members.some((m) => m.id === c.source.sender) ||
      c.run ||
      c.stage === 'done'
    )
      throw Error('任务无法分配到当前共享 Agent');
    c.assignment = cfg.label + ' · ' + cfg.skill;
    b.save(c, (fromBot ? '飞书成员指派给 ' : '负责人指派给 ') + c.assignment);
    if (c.stage === 'inbox') b.move(c, 'todo');
  });
}
export function recoverShared(b) {
  for (const c of b.active())
    if (c.run.shared)
      b.tx(() => {
        c.run.live = false;
        c.run.status = '跟踪已中断，请核对原对话';
        b.save(c, c.run.status);
      });
}

const usage = {
  chat: '直接发消息提问，发「新对话」重置上下文',
  create: '创建任务 标题（换行可写 - [ ] 检查项）',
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

// All mutations are parsed from a verified human DM, never from model output.
// Unlisted DMs cannot bypass the task permission through the generic inbox.
export function shareInbox(b, fs, { agent, signal, invoke, check, status }) {
  const cfg = b.setting('sharing');
  const queues = new Map();
  if (!cfg.enabled || !fs.dm || !fs.enabled || cfg.account !== fs.account || cfg.profile !== fs.profile)
    return () => false;
  const current = () => {
    signal.throwIfAborted();
    if (b.setting('sharing').revision !== cfg.revision) throw Error('共享已变更');
  };
  async function handle(m, member, reply) {
    const allowed = (k) => member.allow.includes(k);
    const input = m.content.trim();
    const denied = '没有此权限。发送「帮助」查看可用操作。';
    const channel = 'shared/' + JSON.stringify([cfg.revision, member.id, m.chat_id]);
    const owned = (c) =>
      c.source?.shared &&
      c.source.sender === member.id &&
      c.source.binding === cfg.binding &&
      c.source.chat === m.chat_id;
    if (input.length > 6000) return '单条消息最多 6000 字。';
    if (input === '帮助')
      return [
        '我的任务 / 查看 K-编号',
        ...member.allow.map((k) => usage[k]),
        '负责人在看板中最终验收。',
      ].join('\n');
    if (input === '新对话') {
      if (!allowed('chat')) return denied;
      b.tx(() => b.set(channel, {}));
      return '下条消息将开启新对话。';
    }
    if (input === '我的任务')
      return b.list().filter(owned).slice(0, 12).map(summary).join('\n\n') || '还没有任务。';
    const create = /^(?:帮我)?(?:创建|新建)任务(?:[：:\s]+([\s\S]+))?$/.exec(input);
    if (create) {
      if (!allowed('create')) return denied;
      const history = b.setting(channel);
      const body = create[1]?.trim() || history.question;
      if (!body) return '请发送「创建任务 标题」，可换行补充描述。';
      const title = body.split('\n')[0].trim().slice(0, 100);
      const source = {
        kind: 'message',
        shared: true,
        binding: cfg.binding,
        sender: member.id,
        account: fs.account,
        profile: fs.profile,
        dm: true,
        name: member.name || '飞书同事',
        chat: m.chat_id,
        message: m.message_id,
        key: fs.account + '/im/' + m.message_id,
      };
      const card = b.tx(() => {
        const checks = [];
        const description = body
          .slice(title.length)
          .split('\n')
          .filter((line) => {
            const item = /^\s*[-*]\s+\[ \]\s+(.+)$/.exec(line);
            if (!item || !item[1].trim() || checks.length >= 30 || item[1].trim().length > 120) return true;
            checks.push({ title: item[1].trim() });
            return false;
          })
          .join('\n')
          .trim();
        const c = b.add(title, description, source);
        if (!c) throw Error('重复任务');
        c.checks = checks;
        if (history.sessionId) c.chatId = history.sessionId;
        if (!create[1] && history.answer)
          c.description = (c.description + '\n\n需求讨论\n' + history.answer).trim().slice(0, 12000);
        b.save(c, '通过机器人创建任务');
        return c;
      });
      return (
        '已创建 ' +
        summary(card) +
        (allowed('assign') ? '\n发送「指派 K-' + card.id + '」交给 ' + cfg.skill + '。' : '')
      );
    }
    const op = /^(查看|指派|分配|执行|勾选|取消勾选)\s*[Kk]-?(\d{1,10})(?:\s+第?(\d+)项?)?$/.exec(input);
    if (op) {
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
      if (op[1] !== '执行') {
        if (!allowed('assign')) return denied;
        assignShared(b, c, true);
        return summary(b.card(c.id)) + (allowed('execute') ? '\n发送「执行 K-' + c.id + '」启动。' : '');
      }
      if (!allowed('execute')) return denied;
      if (!c.assignment || c.stage !== 'todo' || c.run) return '任务尚未指派或已经执行过，请联系负责人。';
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
        b.save(c, '飞书成员发起执行 · ' + cfg.skill);
        b.move(c, 'active');
      });
      const update = (fn) => {
        const fresh = b.card(c.id);
        if (fresh.run?.key !== key || !fresh.run.live) throw Error('已停止跟踪');
        b.tx(() => fn(fresh));
      };
      const finish = async () => {
        let result;
        try {
          await reply('K-' + c.id + ' 已开始，结束后会通知你。');
          current();
          if (!b.card(c.id).run?.live) throw Error('已停止跟踪');
          result = await agent().ask({
            config: cfg,
            execute: true,
            signal: AbortSignal.any([signal, AbortSignal.timeout(3600000)]),
            text: 'K-' + c.id + ' ' + taskText(c),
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
            b.move(t, 'todo');
          });
          return 'K-' + c.id + ' 未能确认结果，请负责人在看板核对。';
        }
        current();
        update((t) => {
          Object.assign(t.run, { status: '等待验收', live: false, result: result.slice(0, 12000) });
          b.save(t, 'Agent 已返回结果');
          b.move(t, 'review');
        });
        return 'K-' + c.id + ' 已提交负责人验收。\n' + result;
      };
      // A long task should not block progress queries or further discussion.
      return { background: finish() };
    }
    if (!allowed('chat') || /^(?:执行|指派|分配|勾选|取消勾选|完成任务|验收|查看 K-)/.test(input))
      return denied;
    const previous = b.setting(channel).sessionId;
    const answer = await agent().ask({
      config: cfg,
      previous,
      execute: false,
      text: input,
      signal: AbortSignal.any([signal, AbortSignal.timeout(600000)]),
      created: ({ sessionId }) => {
        current();
        b.tx(() => b.set(channel, { sessionId, question: input }));
      },
    });
    current();
    b.tx(() => b.set(channel, { ...b.setting(channel), answer: answer.slice(0, 5000) }));
    return answer;
  }
  return (m) => {
    if (m.chat_type !== 'p2p') return false;
    const member = cfg.members.find((v) => v.id === m.sender_id);
    if (
      !member ||
      (m.sender_type != null && m.sender_type !== 'user') ||
      (m.message_type && m.message_type !== 'text') ||
      typeof m.content !== 'string' ||
      !m.content.trim() ||
      /^Agento · |^K-\d+ · /.test(m.content) ||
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
    const reply = async (text) => {
      await check();
      current();
      // Prefix also prevents the CLI interpreting an answer as a file reference.
      await invoke([
        'im',
        '+messages-reply',
        '--as',
        'bot',
        '--message-id',
        m.message_id,
        '--idempotency-key',
        randomUUID(),
        '--text',
        'Agento · ' +
          (text.length > 3600 ? text.slice(0, 3550) + '…（内容较长，请联系负责人查看全文）' : text),
      ]);
    };
    const job = (queues.get(member.id) || Promise.resolve())
      .then(async () => {
        await check();
        current();
        let answer;
        try {
          answer = await handle(m, member, reply);
        } catch {
          current();
          answer = '处理未成功，请联系负责人核对设备与会话，或发送「新对话」。';
        }
        current();
        if (answer?.background) {
          answer.background.then(reply).catch(() => {
            if (!signal.aborted) status.sharing = '共享执行已停止或回执失败';
          });
          return;
        }
        await reply(answer);
        status.sharing = '已回复';
      })
      .catch(() => {
        if (!signal.aborted) status.sharing = '共享响应失败，请核对配置';
      })
      .finally(() => {
        if (queues.get(member.id) === job) queues.delete(member.id);
      });
    queues.set(member.id, job);
    return job;
  };
}

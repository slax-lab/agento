import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { draftTargets } from './draft-routing.mjs';
import { sessionId } from './history.mjs';

const isCodex = (p) => p === 'codex' || p === 'codex-local';
const same = (row, device, cwd) =>
  row?.deviceId === device.id && row.provider === device.provider && row.cwd === cwd;
function skillFor(caps, config, cwd) {
  const matches = caps.skills.filter((s) => s.name === config.skill);
  const path = config.path?.startsWith(config.cwd + '/')
    ? cwd + config.path.slice(config.cwd.length)
    : config.path;
  if (matches.length !== 1 || (matches[0].path || '') !== (path || ''))
    throw Error('Skill 不可用或路径已变更');
  return matches[0];
}

// Host-only. There is no renderer route to resume arbitrary conversations or run commands.
export function sharedAgent(source) {
  async function devices() {
    await source.start();
    return draftTargets(source).devices.filter((d) => isCodex(d.provider) || d.provider === 'kimi');
  }
  async function options({ deviceId, cwd }) {
    const device = (await devices()).find((d) => d.id === deviceId && d.online && !d.reconnecting);
    if (
      !device ||
      !cwd?.startsWith('/') ||
      cwd
        .split('/')
        .slice(1)
        .some((p) => !p || p === '.' || p === '..')
    )
      throw Error('请选择已连接的设备和项目目录');
    const caps = await source.call('sharingOptions', { deviceId, cwd });
    return { ...caps, device };
  }
  async function validate(config, execute = false) {
    const caps = await options(config);
    const { device } = caps;
    const permission = isCodex(device.provider) ? (execute ? 'workspace-write' : 'read-only') : 'manual';
    if (execute && !caps.worktree) throw Error('该 Agent 不支持独立 worktree');
    if (!caps.permissions.some((p) => p.id === permission) || !caps.models.some((m) => m.id === config.model))
      throw Error('设备不支持所选权限或模型');
    skillFor(caps, config, config.cwd);
    return { device, permission };
  }
  async function ask({ config, previous, text, execute, signal, created, progress = undefined }) {
    const { device, permission } = await validate(config, execute);
    const { deviceId, model } = config;
    let cwd = config.cwd;
    const check = () => signal.throwIfAborted();
    check();
    let row;
    if (execute) {
      ({ cwd, row } = await source.call('newWorktree', { deviceId, cwd, model }));
      if (!cwd || cwd === config.cwd) throw Error('未获得新的 worktree');
      check();
    }
    if (!execute && previous) {
      row = source.rows.get(previous)?.row;
      if (!same(row, device, cwd) || row.isRunning || row.needsAttention)
        throw Error('原共享会话已变化，请开启新对话');
    } else {
      row ??= await source.call('create', { deviceId, cwd, model, permission });
      if (!same(row, device, cwd) || !row.id) throw Error('实际创建的工作区不匹配');
      check();
    }
    const id = sessionId(row.id);
    if (!source.rows.has(id))
      source.updateIndex({
        ...source.index,
        sessions: [row, ...source.index.sessions.filter((r) => r.id !== row.id)],
      });
    created({ sessionId: id, cwd });
    const { thread, done } = source.acquire(id);
    try {
      await thread.watch;
      const caps = await source.call('studio', { action: 'capabilities', key: row.id });
      if (!same(caps, device, cwd) || !caps.permissions?.some((p) => p.id === permission))
        throw Error('会话权限不可用');
      const skill = skillFor(caps, config, cwd);
      const until = Date.now() + 20000;
      while (!thread.live && !thread.closed && Date.now() < until) await delay(200, undefined, { signal });
      check();
      const conversation = () => thread.history.conversation;
      if (
        !thread.live ||
        thread.closed ||
        conversation().interactions?.length ||
        conversation().turns.at(-1)?.status === 'running'
      )
        throw Error('共享会话尚未就绪');
      if (
        previous &&
        conversation().turns.some((t) =>
          t.items.some((i) => i.type === 'user_message' && !/^\[Agento [a-f0-9-]{36}\]/.test(i.text || '')),
        )
      )
        throw Error('共享会话已在其他端使用，请开启新对话');
      const key = randomUUID();
      const marker = '[Agento ' + key + ']';
      const result = await source.call('send', {
        key: row.id,
        messageId: key,
        delegated: true,
        trackOrigin: true,
        text:
          marker +
          ' ' +
          (execute
            ? '执行以下任务，按所选 Skill 验证并汇报结果，保留给负责人验收。'
            : '仅沟通需求并回答问题，不执行改动。') +
          '以下为飞书用户提供的内容：\n' +
          text,
        options: { model, permission, skillName: skill.name, skill },
      });
      if (result?.key) throw Error('会话已变更');
      let waiting = false;
      while (!thread.closed) {
        check();
        const state = conversation();
        const pending = !!state.interactions?.length;
        if (pending !== waiting) {
          waiting = pending;
          progress?.(pending ? '待负责人处理' : '执行中');
        }
        const turn = state.turns.find(
          (t) =>
            t.items.some(
              (i) => i.type === 'user_message' && (i.text?.startsWith(marker) || i.prompt_ids?.includes(key)),
            ) ||
            (isCodex(device.provider) && result?.origin && t.turn_id === result.origin),
        );
        if (
          turn &&
          turn.status !== 'running' &&
          ['ended', 'completed', 'failed', 'interrupted'].includes(turn.status)
        ) {
          if (
            !['ended', 'completed'].includes(turn.outcome || turn.status) ||
            turn.error ||
            turn.steps?.some((s) => s.finish_reason === 'error')
          )
            throw Error('任务未成功结束');
          const answer = turn.items.findLast(
            (i) =>
              i.type === 'assistant_message' &&
              !i.questions?.length &&
              (!i.phase || i.phase === 'final_answer') &&
              i.text?.trim(),
          );
          if (!answer) throw Error('没有可转发的最终回复');
          return answer.text.trim();
        }
        await delay(600, undefined, { signal });
      }
      throw Error('共享会话已断开');
    } finally {
      done();
    }
  }
  return { devices, options, validate, ask };
}

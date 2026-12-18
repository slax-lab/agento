import { enabled } from './enhancements.mjs';
import { createHash } from 'node:crypto';
import { guidance, mentionNames } from './mentions.mjs';
import { draftTargets } from './draft-routing.mjs';
import { dispatchGroup, maxMembers, taskPlan } from './task-group.mjs';

const namesIn = content => mentionNames(content.filter(b => b.type === 'text').map(b => b.text).join('\n'));
const targetsFor = (source, names) => {
  const explicit = names.filter(n => n !== 'Agent');
  return draftTargets(source).devices.filter(d =>
    d.online && !d.reconnecting && !d.local && d.projects.length && (!explicit.length || explicit.includes(d.agent)));
};

async function results(source, sid, keys, signal, wait) {
  signal.throwIfAborted();
  const rows = await source.call('studio', { action: wait ? 'waitTasks' : 'tasks', source: sid, keys });
  signal.throwIfAborted();
  return rows.filter(r => r.key ? keys.includes(r.key) : r.source === sid && keys.includes(r.requestKey)).map(r => ({
    key: r.key || r.requestKey, status: r.status, summary: r.summary, error: r.error, model: r.model,
  }));

}

// DSH assembles its tool list before committing user/message. Install on an
// owner prompt, but grant access only once that prompt reaches the active step.
export function nativeMentionTool(source, agent, state) {
  const sid = agent.session.id;
  return {
    name: 'agent_connect',
    host: 'independent',
    description: '用户 @Agent 或点名远程 Agent 时协作。' + guidance +
      '先用 targets 查看候选设备和项目，再用 send 一次提交 1 到 8 份分工，每项使用返回的 deviceId 和 cwd。' +
      '用户指定的模型和推理强度原样填写 model 和 effort。wait 默认为 true，最多等 60 秒。status 查询本次任务，不要重发已提交的任务。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: ['targets', 'send', 'status'] },
        wait: { type: 'boolean' },
        tasks: {
          type: 'array', minItems: 1, maxItems: maxMembers,
          items: {
            type: 'object', additionalProperties: false, required: ['deviceId', 'cwd', 'role'],
            properties: { deviceId: { type: 'string' }, cwd: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, role: { type: 'string', description: '独立的任务说明和必要上下文' } },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute({ action, tasks, wait = true }, exec) {
      const current = state.current;
      const check = () => {
        exec.signal.throwIfAborted();
        if (!enabled(source.preferences?.state, 'dispatch') || source.disposed || exec.agent?.session?.id !== sid || !current || state.current !== current)
          throw Error('当前消息没有授权远程 Agent 协作');
      };
      check();
      if (action === 'status') return JSON.stringify(await results(source, sid, current.keys, exec.signal, wait));
      const available = () => targetsFor(source, current.names);
      const devices = available();
      if (action === 'targets') return JSON.stringify(devices.map(d => ({
        deviceId: d.id, name: d.label, projects: d.projects.slice(0, 24),
      })));
      if (action !== 'send' || !Array.isArray(tasks) || !tasks.length || tasks.length > maxMembers)
        throw Error('请提供有效的远程任务');
      const requestKey = createHash('sha256').update(JSON.stringify([sid, current.rpcId, tasks])).digest('hex');
      const plan = taskPlan({
        mode: tasks.length > 1 ? 'cluster' : 'wait', prompt: '请完成以下任务并返回结果。', members: tasks, requestKey,
      }, devices);
      const verify = list => tasks.map(({ deviceId, cwd, role, model, effort }) => {
        const device = list.find(d => d.id === deviceId);
        if (!device?.projects.includes(cwd) || !role?.trim()) throw Error('请使用当前可用的远程项目并说明任务');
        return [device.label, cwd, model, effort].filter(Boolean).join(' · ') + '\n' + role.trim();
      }).join('\n\n');
      const reason = verify(devices);
      const decision = await agent.ctx.get('approval')?.request({
        agent: exec.agent, toolName: 'agent_connect', callId: exec.callId, signal: exec.signal, reason,
      });
      if (decision !== 'allowed-once') return '此次派发未获确认，请勿重试。';
      check();
      if (verify(available()) !== reason) throw Error('远程目标已改变');
      const submitted = await dispatchGroup(plan, member => {
        check();
        if (!current.keys.includes(member.requestKey)) current.keys.push(member.requestKey);
        return source.call('approvedDispatch', { source: sid, ...member });
      });
      void source.call('index').then(index => source.updateIndex(index)).catch(() => {});
      return JSON.stringify({ submitted, tasks: wait ? await results(source, sid, current.keys, exec.signal, true) : [] });
    },
  };
}

export function installMentions(ctx, source) {
  const pending = new Map();
  const active = new Map();
  function ensure(agent) {
    const sid = agent.session.id;
    if (!pending.has(sid) || active.get(sid)?.agent === agent) return;
    const state = { agent };
    state.remove = agent.ctx.get('tools').register(nativeMentionTool(source, agent, state));
    active.set(sid, state);
    agent.ctx.on('dispose', () => {
      if (active.get(sid) === state) active.delete(sid);
    });
  }
  ctx.on('agent/created', ({ agent }) => ensure(agent));
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message' || event.data.source?.kind !== 'user') return;
    const state = active.get(session.id);
    if (!state) return;
    const { principal, rpcId } = event.data.source;
    const names = namesIn(event.data.content);
    state.current = enabled(source.preferences?.state, 'dispatch') && !principal && names.length ? { names, rpcId, keys: [] } : undefined;
  }, { global: true });
  ctx.on('dispose', () => {
    for (const state of active.values()) {
      state.current = undefined;
      state.remove();
    }
    active.clear();
  });
  return async (original, request, ...args) => {
    if (!enabled(source.preferences?.state, 'dispatch') || request.sessionId?.startsWith('agent-connect-') || !namesIn(request.content).length) return original(request, ...args);
    const sid = request.sessionId;
    if (!await source.call('studio', { action: 'canLead' })) throw Error('Agento MCP 暂不可用');
    pending.set(sid, request.requestId);
    try {
      const agent = ctx.agents.get(sid);
      if (agent) ensure(agent);
      return await original(request, ...args);
    } finally {
      if (pending.get(sid) === request.requestId) pending.delete(sid);
    }
  };
}

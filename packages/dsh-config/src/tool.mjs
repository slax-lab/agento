// Both clients use the same validated operations. Native DSH additionally asks
// for a one-shot approval in the initiating session before each mutation.
export function registerConfig(ctx, name, description, settings, actions = {}) {
  const keys = Object.keys(settings);
  const inputSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      key: { type: 'string', enum: keys },
      value: { type: 'string', description: 'Use true or false for switches. Omit to inspect.' },
      action: { type: 'string', enum: Object.keys(actions) },
      input: { type: 'string', description: 'JSON object encoded as text. Call action=help for fields.' },
    },
  };
  const info =
    description +
    ' Use {} to inspect settings, key and value to change a setting, or action and input for operations. Never pass credentials.';
  async function invoke(args, approve) {
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).some((k) => !['key', 'value', 'action', 'input'].includes(k))
    )
      throw Error('配置参数无效');
    const { key, value, action, input } = args;
    if (action !== undefined) {
      if (
        typeof action !== 'string' ||
        !Object.hasOwn(actions, action) ||
        key !== undefined ||
        value !== undefined
      )
        throw Error('未知配置操作');
      if (action === 'help') return Object.fromEntries(Object.entries(actions).map(([k, v]) => [k, v.help]));
      if (input !== undefined && (typeof input !== 'string' || input.length > 32000))
        throw Error('请传入 JSON 文本');
      const p = JSON.parse(input ?? '{}');
      if (!p || Array.isArray(p) || typeof p !== 'object') throw Error('请传入 JSON 对象');
      const op = actions[action];
      if (op.write) await approve(name + ' · ' + op.help + '\n' + JSON.stringify(p));
      return (await op.run(p)) ?? { ok: true };
    }
    if (input !== undefined || (key !== undefined && !keys.includes(key))) throw Error('未知设置');
    if (value !== undefined) {
      const item = settings[key];
      if (!key || typeof value !== 'string' || !item.options.includes(value))
        throw Error('请检查设置名称和可选值');
      await approve(name + ' · ' + item.label + ' → ' + ({ true: '开启', false: '关闭' }[value] || value));
      await item.write(value);
    }
    const result = {};
    for (const k of key ? [key] : keys) {
      const item = settings[k];
      result[k] = { label: item.label, value: await item.read(), options: item.options };
    }
    return result;
  }
  ctx.inject(['tools', 'approval', 'agents'], (scope) => {
    scope.tools.register({
      name,
      host: 'independent',
      description: info + ' Changes require human approval.',
      parameters: inputSchema,
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute(args, { agent, signal, callId }) {
        const active = () =>
          agent &&
          scope.agents.get(agent.id) === agent &&
          agent.status === 'running' &&
          scope.agents.currentInitiator() === agent &&
          agent.session.header.origin !== 'subagent' &&
          !signal.aborted;
        if (!active()) throw Error('请在当前 DSH 主对话中配置');
        return JSON.stringify(
          await invoke(args, async (reason) => {
            const decision = await scope.approval.request({ agent, callId, signal, toolName: name, reason });
            if (decision !== 'allowed-once' || !active()) throw Error('未获授权，配置未变更');
          }),
        );
      },
    });
  });
  return { tool: { name, description: info, inputSchema }, invoke };
}

export function toggle(label, read, write) {
  return { label, read, options: ['true', 'false'], write: (value) => write(value === 'true') };
}

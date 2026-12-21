// Bundled separately by each plugin. Host settings must never be reachable via
// the phone / bot bridges, or via an approval inferred from a model response.
export function registerConfig(ctx, name, description, settings) {
  const keys = Object.keys(settings);
  ctx.inject(['tools', 'approval', 'agents'], (scope) => {
    scope.tools.register({
      name,
      host: 'independent',
      description:
        description +
        ' Call with {} to inspect settings. To change one, pass key and value (as text). Requires human approval. Never pass credentials.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          key: { type: 'string', enum: keys },
          value: { type: 'string', description: 'Use true or false for switches. Omit to inspect.' },
        },
      },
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
        if (
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args) ||
          Object.keys(args).some((k) => !['key', 'value'].includes(k))
        )
          throw Error('配置参数无效');
        const { key, value } = args;
        if (key !== undefined && !keys.includes(key)) throw Error('未知设置');
        if (value !== undefined) {
          const item = settings[key];
          if (!key || typeof value !== 'string' || !item.options.includes(value))
            throw Error('请检查设置名称和可选值');
          const reason =
            name + ' · ' + item.label + ' → ' + ({ true: '开启', false: '关闭' }[value] || value);
          const decision = await scope.approval.request({ agent, callId, signal, toolName: name, reason });
          if (decision !== 'allowed-once' || !active()) throw Error('未获授权，配置未变更');
          await item.write(value);
        }
        const result = {};
        for (const k of key ? [key] : keys) {
          const item = settings[k];
          result[k] = { label: item.label, value: await item.read(), options: item.options };
        }
        return JSON.stringify(result);
      },
    });
  });
}

export function toggle(label, read, write) {
  return { label, read, options: ['true', 'false'], write: (value) => write(value === 'true') };
}

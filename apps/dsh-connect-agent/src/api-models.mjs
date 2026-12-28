export const modelNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/;
export const maxApiModels = 16;

export function modelIssue(models, shares) {
  const names = new Set();
  for (const row of models) {
    const model = row.model.trim();
    if (!modelNamePattern.test(model)) return '模型名以英文字母或数字开头，可含 . _ : / -，最多 100 个字符。';
    if (names.has(model)) return '同一凭证下的模型名不能重复。';
    if (!shares.some((s) => s.id === row.shareId && s.enabled)) return '请为每个模型选择已启用的共享 Agent。';
    names.add(model);
  }
}

export function apiExample(protocol, model, conversation) {
  const id = conversation.trim();
  const question = id ? '请继续。' : '你好，请回复 OK。';
  if (protocol === 'mcp') {
    return {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'ask', arguments: { model, question, ...(id && { conversation: id }) } },
    };
  }
  return {
    model, stream: true, ...(id && { conversation_id: id }),
    messages: [{ role: 'user', content: question }],
  };
}

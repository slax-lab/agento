// lark-cli renders mention keys as @displayName and drops the mention IDs.
// Names are not identities. Read the original message only for candidates.
export function groupRouter({ resolveBot, invoke, signal, status, accept, collect }) {
  let bot;
  const pending = new Map();
  async function route(m) {
    if (!bot) {
      const id = await resolveBot();
      if (!/^ou_[\w-]+$/.test(id)) throw Error('无法确认机器人身份');
      bot = id;
    }
    signal.throwIfAborted();
    const result = await invoke(['api', 'GET', '/open-apis/im/v1/messages/' + m.message_id, '--as', 'bot']);
    signal.throwIfAborted();
    const item = result.items?.find((row) => row.message_id === m.message_id);
    if (
      !item ||
      item.chat_id !== m.chat_id ||
      item.sender?.id !== m.sender_id ||
      item.sender.sender_type !== 'user' ||
      item.deleted ||
      item.updated ||
      item.msg_type !== m.message_type
    )
      return;
    const mentions = item.mentions || [];
    const ours = mentions.filter((x) => (x.id?.open_id ?? x.id) === bot);
    if (!ours.length) return collect(m);
    let content = m.content;
    if (m.message_type === 'text') {
      const raw = JSON.parse(item.body.content).text;
      // Use keys, not display names, so other people mentioned keep their names.
      content = raw.replace(/@_user_\d+/g, (key) => {
        const mention = mentions.find((x) => x.key === key);
        if (!mention) return key;
        return ours.includes(mention) ? '' : '@' + (mention.name || key);
      });
    } else {
      for (const x of ours)
        for (const token of [x.name && '@' + x.name, x.key, '@' + bot])
          if (token) content = content.replace(token, '');
    }
    content = content.trim().replace(/^[，,:：]\s*/, '');
    accept({ ...m, verifiedMention: true, content: content || '帮助', message_type: 'text' });
  }
  return (m) => {
    if (
      m.chat_type !== 'group' ||
      !['text', 'post'].includes(m.message_type) ||
      typeof m.content !== 'string' ||
      !m.content.includes('@') ||
      !/^om_[\w-]+$/.test(m.message_id) ||
      !/^oc_[\w-]+$/.test(m.chat_id) ||
      !/^ou_[\w-]+$/.test(m.sender_id) ||
      (m.sender_type && m.sender_type !== 'user')
    )
      return collect(m);
    // Preserve the ordering of follow-ups without blocking on generation.
    const key = m.sender_id;
    const job = (pending.get(key) || Promise.resolve())
      .then(() => {
        signal.throwIfAborted();
        return route(m);
      })
      .catch(() => {
        if (!signal.aborted) status.sharing = '群 @ 验证失败，请检查机器人读取原消息的权限';
      })
      .finally(() => {
        if (pending.get(key) === job) pending.delete(key);
      });
    pending.set(key, job);
    return job;
  };
}

// Use structured message bodies even for partial edits. Passing raw Markdown
// to the CLI would let it resolve images/paths on the bot host. Do not let
// generated Feishu tags mention real members or inject interactive actions.
export function markdown(text) {
  return text
    .replace(
      /<(?=\s*\/?\s*(?:at|a|img|action|button|person|link|mention|media|file|card|select|input|date_picker)\b)/gi,
      '&lt;',
    )
    .replace(/!\[/g, '\\![')
    .replace(/\]\(\s*(?:javascript|file|data|vbscript|lark|feishu):/gi, '](blocked-');
}

export function replyCard(text, title = 'Agento', streaming = false) {
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      ...(streaming && { streaming_mode: true, summary: { content: '正在回复…' } }),
    },
    header: { template: 'blue', title: { tag: 'plain_text', content: title } },
    body: {
      elements: [{ tag: 'markdown', content: markdown(text), ...(streaming && { element_id: 'answer' }) }],
    },
  };
}
export function groupCard(text, title) {
  return ['--msg-type', 'interactive', '--content', JSON.stringify(replyCard(text, title))];
}

import { randomUUID } from 'node:crypto';
import { groupCard, privatePost } from './mentions.mjs';

const messages = '/open-apis/im/v1/messages/';
const clip = (text) =>
  text.length > 3600
    ? Array.from(text).slice(0, 3550).join('') + '…（内容较长，请联系负责人查看全文）'
    : text;

// One independent update queue per Feishu message. Keep only the latest
// complete snapshot. Never let a slow edit land after the final answer.
export function botReply({ m, cfg, invoke, check, current, status }) {
  const group = m.chat_type === 'group';
  const api = (method, path, data) =>
    invoke(['api', method, path, '--as', 'bot', ...(data ? ['--data', JSON.stringify(data)] : [])]);
  const reactions = messages + m.message_id + '/reactions';
  let marker,
    sent,
    last = '',
    at = 0,
    inflight,
    edits = 0,
    disabled = false,
    closed = false;
  const authorized = async () => {
    current();
    await check();
    current();
  };
  const start = async () => {
    if (cfg.reaction === false) return;
    try {
      current();
      const res = await api('POST', reactions, { reaction_type: { emoji_type: 'OnIt' } });
      marker = res?.reaction_id;
    } catch {
      status.feedback = '表情回复不可用，请检查机器人表情权限';
    }
  };
  const request = randomUUID(),
    first = randomUUID();
  async function write(text, final) {
    const body = clip(text);
    if (body === last) return;
    await authorized();
    const args = group ? groupCard(body) : privatePost(body);
    if (!sent) {
      const r = await invoke([
        'im',
        '+messages-reply',
        '--as',
        'bot',
        '--message-id',
        m.message_id,
        '--idempotency-key',
        final ? request : first,
        ...args,
      ]);
      if (!final) {
        if (
          !/^om_[\w-]+$/.test(r?.message_id) ||
          r.message_id === m.message_id ||
          (r.chat_id && r.chat_id !== m.chat_id)
        )
          throw Error('未确认回复 ID');
        sent = r.message_id;
      }
    } else {
      const payload = { ...(!group && { msg_type: 'post' }), content: args.at(-1) };
      await api(group ? 'PATCH' : 'PUT', messages + sent, payload);
      edits++;
    }
    last = body;
  }
  function partial(text) {
    if (
      cfg.stream === false ||
      disabled ||
      closed ||
      !text?.trim() ||
      inflight ||
      (!group && edits >= 16) ||
      Date.now() - at < 1200
    )
      return;
    at = Date.now();
    inflight = write(text, false)
      .catch(() => {
        disabled = true;
        status.feedback = '流式更新不可用，将直接回复结果';
      })
      .finally(() => {
        inflight = null;
      });
  }
  async function finish(text) {
    closed = true;
    try {
      await inflight;
      try {
        await write(text, true);
      } catch (e) {
        if (!sent) throw e;
        sent = null;
        await write(text, true);
      }
    } finally {
      if (marker) {
        try {
          await authorized();
          await api('DELETE', reactions + '/' + encodeURIComponent(marker));
        } catch {
          status.feedback = '处理表情未能移除';
        }
      }
    }
  }
  return { start, partial, finish };
}

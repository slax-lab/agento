import { randomUUID } from 'node:crypto';
import { groupCard, markdown, replyCard } from './mentions.mjs';

const messages = '/open-apis/im/v1/messages/';
const cards = '/open-apis/cardkit/v1/cards';
const clip = (text) =>
  text.length > 18000
    ? Array.from(text).slice(0, 17800).join('') + '…（内容较长，请联系负责人查看全文）'
    : text;

// Serialize each reply independently. CardKit replaces a component with a full
// snapshot, so a slow network only needs the most recent queued update.
export function botReply({ m, cfg, invoke, check, current, status }) {
  const api = (method, path, data) =>
    invoke(['api', method, path, '--as', 'bot', ...(data ? ['--data', JSON.stringify(data)] : [])]);
  const reactions = messages + m.message_id + '/reactions';
  const title = cfg.name || 'Agento';
  let marker,
    sent,
    card,
    sequence = 0,
    last = '',
    inflight,
    queued,
    timer,
    at = 0,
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
  const id = randomUUID();
  const step = () => ({ sequence: ++sequence, uuid: randomUUID() });
  async function stopStream() {
    if (!card) return;
    const url = cards + '/' + card + '/settings';
    current();
    await api('PATCH', url, {
      settings: JSON.stringify({
        config: {
          streaming_mode: false,
          summary: { content: Array.from(last).slice(0, 80).join('') || 'Agento' },
        },
      }),
      ...step(),
    });
    card = null;
  }
  async function write(text, final) {
    const body = clip(text);
    if (body === last) return;
    await authorized();
    if (!sent) {
      let args = groupCard(body, title);
      if (!final) {
        try {
          const created = await api('POST', cards, {
            type: 'card_json',
            data: JSON.stringify(replyCard(body, title, true)),
          });
          if (typeof created?.card_id !== 'string' || !/^\d{1,20}$/.test(created.card_id))
            throw Error('卡片 ID 不可用');
          card = created.card_id;
          args = [
            '--msg-type',
            'interactive',
            '--content',
            JSON.stringify({ type: 'card', data: { card_id: card } }),
          ];
        } catch {
          status.feedback = '原生流式卡片不可用，已切换为普通卡片更新。请检查创建与更新卡片权限。';
        }
      }
      current();
      const r = await invoke([
        'im',
        '+messages-reply',
        '--as',
        'bot',
        '--message-id',
        m.message_id,
        '--idempotency-key',
        id,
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
    } else if (card) {
      try {
        await api('PUT', cards + '/' + card + '/elements/answer/content', {
          content: markdown(body),
          ...step(),
        });
      } catch {
        current();
        await stopStream().catch(() => {});
        card = null;
        current();
        await api('PATCH', messages + sent, { content: JSON.stringify(replyCard(body, title)) });
      }
    } else {
      await api('PATCH', messages + sent, { content: JSON.stringify(replyCard(body, title)) });
    }
    last = body;
  }
  let disabled = false,
    placeholder;
  function flush() {
    if (closed || disabled || inflight || !queued || timer) return;
    const wait = at + (card ? 300 : 1200) - Date.now();
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, wait);
      timer.unref?.();
      return;
    }
    at = Date.now();
    const text = queued;
    queued = null;
    inflight = write(text, false)
      .catch(() => {
        disabled = true;
        status.feedback = '流式更新中断，将直接回复结果';
      })
      .finally(() => {
        inflight = null;
        flush();
      });
  }
  function partial(text) {
    if (cfg.stream === false || disabled || closed || !text?.trim()) return;
    clearTimeout(placeholder);
    queued = text;
    flush();
  }
  async function finish(text) {
    closed = true;
    clearTimeout(placeholder);
    clearTimeout(timer);
    queued = null;
    try {
      await inflight;
      try {
        await write(text, true);
      } catch (e) {
        if (!sent) throw e;
        await authorized();
        await invoke([
          'im',
          '+messages-reply',
          '--as',
          'bot',
          '--message-id',
          m.message_id,
          '--idempotency-key',
          randomUUID(),
          ...groupCard(clip(text), title),
        ]);
      }
    } finally {
      if (card) {
        try {
          await authorized();
          await stopStream();
        } catch {
          status.feedback = '流式卡片未能正常结束';
        }
      }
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
  function thinking() {
    if (cfg.stream === false || closed || inflight || last || queued) return;
    placeholder = setTimeout(() => partial('正在思考…'), 1000);
    placeholder.unref?.();
  }
  return { start, partial, finish, thinking };
}

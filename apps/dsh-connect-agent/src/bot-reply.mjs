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
  const reply = (nonce, args) =>
    invoke([
      'im',
      '+messages-reply',
      '--as',
      'bot',
      '--message-id',
      m.message_id,
      '--idempotency-key',
      nonce,
      ...(m.chat_type === 'group' ? ['--reply-in-thread'] : []),
      ...args,
    ]);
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
    closed = false,
    phase = '已接收',
    shown = '',
    ticker;
  const began = Date.now();
  const elapsed = () => {
    const s = Math.round((Date.now() - began) / 1000);
    return s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
  };
  const note = (done = false) => (done ? '已完成' : phase) + ' · 用时 ' + elapsed();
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
      if (!final && cfg.stream !== false) {
        try {
          const created = await api('POST', cards, {
            type: 'card_json',
            data: JSON.stringify(replyCard(body, title, true, note())),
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
      const r = await reply(id, args);
      if (!final) {
        if (
          !/^om_[\w-]+$/.test(r?.message_id) ||
          r.message_id === m.message_id ||
          (r.chat_id && r.chat_id !== m.chat_id)
        )
          throw Error('未确认回复 ID');
        sent = r.message_id;
        if (card && !ticker) {
          ticker = setInterval(() => {
            if (!closed && !disabled && !inflight) void showStatus().catch(() => {});
          }, 15000);
          ticker.unref?.();
        }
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
        await api('PATCH', messages + sent, { content: JSON.stringify(replyCard(body, title, false, note(final))) });
      }
    } else {
      await api('PATCH', messages + sent, { content: JSON.stringify(replyCard(body, title, false, note(final))) });
    }
    last = body;
  }
  // The status line only exists on a native streaming card.
  async function showStatus(done = false) {
    const text = note(done);
    if (!card || text === shown) return;
    await authorized();
    await api('PUT', cards + '/' + card + '/elements/status/content', { content: markdown(text), ...step() });
    shown = text;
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
  function status_(text) {
    const value = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    if (!value || value === phase || closed) return;
    phase = value;
    if (cfg.stream === false || disabled || inflight || !card) return;
    inflight = showStatus()
      .catch(() => {})
      .finally(() => {
        inflight = null;
        flush();
      });
  }
  // A group request opens its own topic right away. The reply's thread ID
  // keys the conversation, so follow-ups in that topic continue it.
  async function open() {
    if (m.chat_type !== 'group' || m.thread_id) return;
    clearTimeout(placeholder);
    await write('正在处理…', false);
    const r = await api('GET', messages + sent);
    current();
    const thread = r?.items?.find((x) => x.message_id === sent)?.thread_id;
    return typeof thread === 'string' && /^omt_[\w-]+$/.test(thread) ? thread : undefined;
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
    clearInterval(ticker);
    queued = null;
    try {
      await inflight;
      try {
        await write(text, true);
      } catch (e) {
        if (!sent) throw e;
        await authorized();
        await reply(randomUUID(), groupCard(clip(text), title));
      }
    } finally {
      if (card) {
        try {
          await showStatus(true).catch(() => {});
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
  return { start, open, partial, status: status_, finish, thinking };
}

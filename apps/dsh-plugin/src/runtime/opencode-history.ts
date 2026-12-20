import type { Frame } from '@agento/core/kimi';

type Client = (path: string, body?: object, cwd?: string, timeout?: number, method?: string) => Promise<any>;
const deletion = '/session/{sessionID}/message/{messageID}';

// This endpoint operates on the same messages returned by /session/:id/message.
// The older /revert also changes project files. Never use it as a fallback.
export class OpenCodeHistory {
  private contract?: Promise<boolean>;
  private editing = new Set<string>();
  constructor(private http: Client) {}
  supported() {
    return (this.contract ??= this.http('/doc', undefined, undefined, 5000)
      .then((doc) => !!doc?.paths?.[deletion]?.delete)
      .catch(() => {
        this.contract = undefined;
        return false;
      }));
  }
  assertIdle(id: string) {
    if (this.editing.has(id)) throw Error('OpenCode 正在撤回消息，请稍后再试');
  }
  async rewind(id: string, cwd: string, turn: string, tail: string, active: () => boolean) {
    this.assertIdle(id);
    this.editing.add(id);
    let removed = 0;
    const path = '/session/' + encodeURIComponent(id);
    const changed = () => Error('OpenCode 会话已变化，请刷新后重新选择');
    const snapshot = async () => {
      const [status, rows, session] = await Promise.all([
        this.http('/session/status', undefined, cwd),
        this.http(path + '/message', undefined, cwd),
        this.http(path, undefined, cwd),
      ]);
      if (active() || !status || (status[id] && status[id].type !== 'idle'))
        throw Error('请先停止 OpenCode 任务并处理待确认的问题');
      if (session?.id !== id || session.directory !== cwd || session.revert || !Array.isArray(rows))
        throw changed();
      const messages = rows.map((x) => x?.info);
      if (
        messages.some(
          (m) => m?.sessionID !== id || !/^msg_[\w-]+$/.test(m.id) || !['user', 'assistant'].includes(m.role),
        )
      )
        throw changed();
      return messages.map(({ id, role }) => ({ id, role }));
    };
    try {
      if (!(await this.supported())) throw Error('此 OpenCode 未提供仅删除消息的接口');
      const messages = await snapshot();
      const start = messages.findIndex((m) => m.role === 'user' && m.id === turn);
      if (
        start < 0 ||
        messages.findLast((m) => m.role === 'user')?.id !== tail ||
        new Set(messages.map((m) => m.id)).size !== messages.length
      )
        throw changed();
      // The protocol deletes one message at a time. Compare the complete
      // prefix before each write and never retry a request with an unknown outcome.
      for (let i = messages.length - 1; i >= start; i--) {
        if ((await this.http(path + '/message/' + messages[i].id, undefined, cwd, 18000, 'DELETE')) !== true)
          throw changed();
        removed++;
        const left = await snapshot();
        if (left.length !== i || left.some((m, j) => m.id !== messages[j].id)) throw changed();
      }
    } catch (error) {
      if (removed)
        throw Error('OpenCode 已确认删除 ' + removed + ' 条消息，后续操作已停止，请刷新核对剩余记录');
      throw error;
    } finally {
      this.editing.delete(id);
    }
  }
}

const amount = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
export function openCodeFrames(messages: any[]): Frame[] {
  let model = '',
    hasUsage = false;
  const total = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    totalTokens: 0,
  };
  const counted = new Set<string>();
  for (const { info } of messages) {
    if (!info) continue;
    const selected = info.role === 'user' ? info.model : info;
    if (selected?.providerID && selected.modelID) model = selected.providerID + '/' + selected.modelID;
    const t = info.tokens;
    if (info.role !== 'assistant' || !info.id || !t || counted.has(info.id)) continue;
    counted.add(info.id);
    const read = amount(t.cache?.read),
      write = amount(t.cache?.write);
    const input = amount(t.input) + read + write,
      output = amount(t.output) + amount(t.reasoning);
    if (!input && !output) continue;
    hasUsage = true;
    total.inputTokens += input;
    total.outputTokens += output;
    total.cachedInputTokens += read;
    total.cacheWriteInputTokens += write;
    total.totalTokens += amount(t.total) || input + output;
  }
  return [
    ...(model ? [{ type: 'model', model }] : []),
    ...(hasUsage ? [{ type: 'usage', usage: { total } }] : []),
  ];
}

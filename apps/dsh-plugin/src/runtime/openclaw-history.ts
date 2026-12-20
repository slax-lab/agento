import { list, transcript } from './cloud-history';
import type { ClawGateway } from './openclaw';

type Gateway = Pick<ClawGateway, 'supports' | 'allows' | 'call'>;
const changed = () => Error('OpenClaw 消息已变化或缺少原始记录 ID，请刷新后重新选择');
const entryId = (row: any) => {
  const id = row?.__openclaw?.id;
  return typeof id === 'string' && id.trim() === id && id ? id : undefined;
};

export function clawTurns(messages: unknown, busy: boolean) {
  return transcript(
    list(messages).map((m) => (entryId(m) ? { ...m, id: entryId(m) } : m)),
    busy,
  );
}

export class ClawHistory {
  private editing = new Set<string>();
  constructor(
    private gateway: Gateway,
    private busy: (id: string) => boolean,
  ) {}
  assertIdle(id: string) {
    if (this.editing.has(id)) throw Error('OpenClaw 正在修改此会话，请稍后再试');
  }
  private async atMessage<T>(sessionKey: string, fn: (users: string[]) => Promise<T>) {
    this.assertIdle(sessionKey);
    const gateway = this.gateway;
    this.editing.add(sessionKey);
    try {
      const page = await gateway.call('chat.history', { sessionKey, limit: 200 });
      if (this.busy(sessionKey)) throw Error('请先结束 OpenClaw 任务并处理待审批项');
      if (page.sessionKey && page.sessionKey !== sessionKey) throw changed();
      const users: string[] = [];
      for (const m of list(page.messages)) {
        if (m?.role !== 'user') continue;
        const id = entryId(m);
        if (!id || users.includes(id)) throw changed();
        users.push(id);
      }
      return await fn(users);
    } finally {
      this.editing.delete(sessionKey);
    }
  }
  async fork(sessionKey: string, turn?: string) {
    const g = this.gateway;
    if (!g.allows('operator.write') && !g.allows('operator.admin'))
      throw Error('OpenClaw 未授予会话写入权限');
    const full = async () => {
      if (!g.supports('sessions.create') || !g.supports('sessions.fork'))
        throw Error('此 OpenClaw 网关未提供完整分叉');
      if (this.busy(sessionKey)) throw Error('请先结束 OpenClaw 任务并处理待审批项');
      const result = await g.call('sessions.create', {
        parentSessionKey: sessionKey,
        fork: true,
        forkFrom: 'last-completed',
      });
      return result?.key;
    };
    // sessions.fork excludes the user message at entryId. DSH includes
    // the selected answer, so cut at the *next* user entry, when present.
    const key =
      turn === undefined
        ? await full()
        : await this.atMessage(sessionKey, async (users) => {
            const index = users.indexOf(turn);
            if (index < 0) throw changed();
            if (index === users.length - 1) return full();
            if (!g.supports('sessions.fork')) throw Error('此 OpenClaw 网关不支持按轮次分叉');
            const result = await g.call('sessions.fork', { sessionKey, entryId: users[index + 1] });
            return result?.sessionKey;
          });
    if (!key || typeof key !== 'string' || key === sessionKey)
      throw Error('OpenClaw 未返回独立分叉，请刷新列表核对');
    return key;
  }
  async rewind(sessionKey: string, turn: string, tail: string) {
    const g = this.gateway;
    if (!g.supports('sessions.rewind') || !g.allows('operator.admin'))
      throw Error('OpenClaw 撤回需要网关支持 sessions.rewind 并授予管理权限');
    await this.atMessage(sessionKey, async (users) => {
      if (!users.includes(turn) || users.at(-1) !== tail) throw changed();
      await g.call('sessions.rewind', { sessionKey, entryId: turn });
    });
  }
}

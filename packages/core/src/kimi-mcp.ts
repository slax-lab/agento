import type { Conversation, Frame } from './kimi';
// The tool schema only accepts flat string/boolean arguments.
function sameArgs(input: any, args: any) {
  return input && args && typeof input === 'object' && typeof args === 'object' &&
    typeof args.action === 'string' && Object.keys(input).length === Object.keys(args).length &&
    Object.keys(args).every(k => Object.hasOwn(input, k) && input[k] === args[k] &&
      (typeof args[k] === 'string' || typeof args[k] === 'boolean'));
}

export const kimiServer = 'agent-connect';
export const kimiTool = 'mcp__agent-connect__agent_connect';

// Kimi Web advertises a host-wide HTTP service. The MCP POST has no session
// field. Only match a live, executing call in a turn started by this client.
// Never infer the source from the selected tab, cached history or a tool arg.
type Grant = { device: string; message: string; turn?: string; live: Set<string>; consumed: Set<string> };
export class KimiCalls {
  private grants = new Map<string, Grant>();
  private listeners = new Set<() => void>();
  constructor(private conversation: (key: string) => Conversation | undefined) {}
  begin(key: string, device: string, message: string) {
    this.grants.set(key, { device, message, live: new Set(), consumed: new Set() });
  }
  end(key: string) { this.grants.delete(key); }
  observe(key: string, frame: Frame) {
    const grant = this.grants.get(key);
    if (!grant || frame.history_replay || (frame.agent_id && frame.agent_id !== 'main')) return;
    if (frame.type === 'item.ended' && frame.item?.type === 'user_message' &&
        frame.item.prompt_ids?.includes(grant.message)) grant.turn = frame.turn_id;
    if (frame.type === 'turn.ended' && frame.turn?.turn_id === grant.turn) this.end(key);
    if (!grant.turn || frame.turn_id !== grant.turn) return;
    if (frame.type === 'item.ended') grant.live.delete(frame.item?.item_id);
    if (frame.type === 'item.updated' && frame.set?.stage === 'executing' && frame.item_id) {
      grant.live.add(frame.item_id);
      for (const listener of this.listeners) listener();
    }
  }
  async claim(device: string, args: unknown, timeout = 5000, tool = kimiTool) {
    const candidates = [...this.grants].filter(([,g]) => g.device === device);
    if (!candidates.length || this.listeners.size >= 16) throw Error('没有可用的 Kimi 调度请求');
    // HTTP and the session WebSocket can arrive in either order.
    return new Promise<string>((resolve, reject) => {
      const finish = (key?: string) => {
        clearTimeout(timer);
        this.listeners.delete(check);
        if (key) resolve(key);
        else reject(Error('未能唯一核对 Kimi 会话的实时工具调用'));
      };
      const check = () => {
        const matches: [string, Grant, string][] = [];
        for (const [key, g] of candidates) {
          if (!g.turn || this.grants.get(key) !== g) continue;
          const turn = this.conversation(key)?.turns.at(-1);
          if (turn?.turn_id !== g.turn || turn.status !== 'running') continue;
          for (const i of turn.items) {
            if (i.type === 'tool_call' && i.name === tool && i.stage === 'executing' &&
                i.status === 'running' && i.item_id && g.live.has(i.item_id) && sameArgs(i.input, args))
              matches.push([key, g, i.item_id]);
          }
        }
        if (!matches.length) return;
        const [key,g,id] = matches[0];
        if (matches.length > 1 || g.consumed.has(id)) return finish();
        g.consumed.add(id);
        finish(key);
      };
      const timer = setTimeout(finish, timeout);
      this.listeners.add(check);
      check();
    });
  }
}

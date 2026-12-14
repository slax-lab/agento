import type { Item, Turn } from './kimi';

type Step = { id: string; role: 'user' | 'assistant' | 'tool'; title: string; text: string; input?: string };
type Child = Item & { agent_steps: Step[] };

// Qoder and the local Agent SDK identify a child by its parent's tool-use ID.
// A history page may start with the child's output, before its launch is loaded.
export class SDKSubagents {
  private children = new Map<string, Child>();
  private tasks = new Map<string, string>();
  private background = new Set<string>();
  private child(id: string, turns: Turn[]) {
    let item = this.children.get(id);
    if (!item) {
      const key = 'subagent/' + id;
      item = { item_id: key, type: 'subagent', name: '子 Agent', agent_steps: [] };
      this.children.set(id, item);
      const last = turns[turns.length - 1];
      if (last?.status === 'running') last.items.push(item);
      else turns.push({ turn_id: key, ordinal: turns.length, status: 'ended', items: [item] });
    }
    return item;
  }
  private describe(item: Child, info: any) {
    if (info?.subagent_type || info?.name) item.name = info.subagent_type || info.name;
    if (info?.description) item.agent_description = info.description;
    if (info?.prompt) item.input_text = info.prompt;
  }
  consume(p: any, turns: Turn[], eventId?: string): any {
    if (p.subtype === 'background_tasks_changed' && Array.isArray(p.tasks)) {
      const active = new Set<string>(p.tasks.filter((t: any) => t.task_type === 'local_agent').map((t: any) => t.task_id));
      for (const id of this.background) if (!active.has(id)) {
        const item = this.children.get(this.tasks.get(id) ?? '');
        if (item?.status === 'running') item.status = 'inactive';
      }
      this.background = active;
      return null;
    }
    if (p.type === 'system' && ['task_started', 'task_progress', 'task_notification'].includes(p.subtype)) {
      const id = p.tool_use_id || this.tasks.get(p.task_id);
      if (!id || !(this.children.has(id) || p.subagent_type || p.task_type === 'local_agent')) return p;
      const item = this.child(id, turns);
      if (p.task_id) this.tasks.set(p.task_id, id);
      if (p.subtype === 'task_started' || !item.agent_description) this.describe(item, p);
      if (p.last_tool_name) item.agent_activity = p.last_tool_name;
      item.status = p.subtype === 'task_notification' ? (p.status || 'ended') : 'running';
      if (p.summary) item.output = p.summary;
      return null;
    }
    const parent = p.parent_tool_use_id;
    // Final assistant/user records carry complete child blocks. A partial stream
    // for that child must never append tokens to the parent assistant's reply.
    if (parent && p.type === 'stream_event') return null;
    const block = p.event?.content_block;
    if (p.type === 'stream_event' && p.event?.type === 'content_block_start' && block?.type === 'tool_use' && block.id && ['Agent', 'Task'].includes(block.name)) {
      const item = this.child(block.id, turns);
      item.status ??= 'running'; this.describe(item, block.input);
      return null;
    }
    const content = p.message?.content;
    const blocks = parent && typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (!Array.isArray(blocks)) return p;
    const remaining = [];
    for (const [index, b] of blocks.entries()) {
      if (b?.type === 'tool_use' && b.id && (b.name === 'Agent' || b.name === 'Task')) {
        const item = this.child(b.id, turns);
        this.describe(item, b.input);
        if (parent) item.parent_agent = parent;
        item.status ??= 'running';
      } else if (b?.type === 'tool_result' && b.tool_use_id && (this.children.has(b.tool_use_id) || p.tool_use_result?.agentId)) {
        const item = this.child(b.tool_use_id, turns), result = p.tool_use_result;
        if (result?.agentId) this.tasks.set(result.agentId, b.tool_use_id);
        this.describe(item, result);
        item.status = b.is_error ? 'error' : result?.isAsync ? 'running' : 'ended';
        item.output = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((part: any) => part.text || '').join('\n') : '';
      } else if (parent) {
        const item = this.child(parent, turns);
        const stepId = b.id || b.tool_use_id || (p.uuid || eventId || p.message?.id || item.agent_steps.length) + '/' + index;
        const body = b.text ?? (typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((part: any) => part.text || '').join('\n') : '');
        const previous = item.agent_steps.find(step => step.id === stepId);
        const role = b.type === 'text' ? (p.type === 'user' ? 'user' : 'assistant') : 'tool';
        const title = b.name || (role === 'tool' ? '工具结果' : role === 'user' ? '提问' : '回复');
        const input = b.type === 'tool_use' && b.input ? JSON.stringify(b.input, null, 2) : undefined;
        if (previous) { if (body) previous.text = body; if (input) { previous.input = input; previous.title = title; } }
        else if (b.type === 'tool_use' || b.type === 'text' || b.type === 'tool_result') {
          item.agent_steps.push({ id: stepId, role, title, text: body, ...(input ? { input } : {}) });
        }
      } else remaining.push(b);
    }
    if (remaining.length === blocks.length) return p;
    return remaining.length ? { ...p, message: { ...p.message, content: remaining } } : null;
  }
}

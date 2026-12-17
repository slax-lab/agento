import type { Frame } from '@agento/core/kimi';
import type { PooledConversation } from '@agento/core/conversation-pool';

// Only a live completion on this watch can offer a next message. Never
// persist predictions or derive them from a history/initial snapshot.
export class PromptPrediction {
  private controller?: AbortController;
  private attempted?: string;
  value?: { turnId: string; text: string };

  clear() {
    this.controller?.abort();
    this.controller = undefined;
    this.value = undefined;
  }

  observe(entry: PooledConversation | undefined, frame: Frame | undefined, changed: () => void) {
    if (!entry?.loaded || entry.status !== '已连接' || entry.capabilities.readOnly ||
        entry.conversation.interactions.length || entry.conversation.compacting) return this.clear();
    const tail = entry.conversation.turns.at(-1);
    if (!tail || tail.status !== 'ended' || tail.outcome !== 'completed' ||
        (tail.kind && tail.kind !== 'agent')) return this.clear();
    if (this.attempted !== tail.turn_id) this.clear();
    if (!entry.client.predictPrompt || frame?.type !== 'turn.ended' || frame.history_replay ||
        (frame.agent_id && frame.agent_id !== 'main') || frame.turn?.turn_id !== tail.turn_id ||
        this.attempted === tail.turn_id) return;
    this.attempted = tail.turn_id;
    const controller = this.controller = new AbortController();
    void entry.client.predictPrompt(entry.device, entry.session, tail, controller.signal).then(result => {
      if (controller.signal.aborted || typeof result !== 'string') return;
      const text = result.trim();
      if (!text || text.length > 2000) return;
      this.value = { turnId: tail.turn_id, text };
      changed();
    }).catch(() => { /* Optional suggestions must never interrupt a chat. */ });
  }
}

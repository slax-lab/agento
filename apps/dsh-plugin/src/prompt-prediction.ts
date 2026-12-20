import type { Frame } from '@agento/core/kimi';
import type { PooledConversation } from '@agento/core/conversation-pool';

type PredictionEntry = Pick<PooledConversation, 'device' | 'session' | 'client' | 'loaded' | 'status'> & {
  conversation: Pick<PooledConversation['conversation'], 'interactions' | 'turns' | 'compacting'>;
  capabilities: Pick<PooledConversation['capabilities'], 'readOnly'>;
};

// Predictions belong only to a live watch. A completed history page must
// never start a request, even when it contains the most recent turn.
export class PromptPrediction {
  private controller?: AbortController;
  private attempted?: string;
  private accepting?: string;
  private running?: string;
  private timer?: ReturnType<typeof setTimeout>;
  value?: { turnId: string; text: string };

  constructor(private settleMs = 0) {}

  clear() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
    this.running = undefined;
    this.accepting = undefined;
    this.value = undefined;
  }

  observe(entry: PredictionEntry | undefined, frame: Frame | undefined, changed: () => void) {
    if (
      !entry?.loaded ||
      entry.status !== '已连接' ||
      entry.capabilities.readOnly ||
      entry.conversation.interactions.length ||
      entry.conversation.compacting
    )
      return this.clear();
    const tail = entry.conversation.turns.at(-1);
    if (!tail || (tail.kind && tail.kind !== 'agent')) return this.clear();
    const main = frame && !frame.history_replay && (!frame.agent_id || frame.agent_id === 'main');
    if (tail.status === 'running') {
      this.clear();
      if (main) this.running = tail.turn_id;
      return;
    }
    if (tail.status !== 'ended' || tail.outcome !== 'completed') return this.clear();
    // Claude pushes a suggestion later on the same stream. Only accept
    // the result for the completed turn this reader actually witnessed.
    if (main && frame.type === 'prompt_suggestion') {
      if (this.accepting !== tail.turn_id || frame.turn_id !== tail.turn_id || this.value) return;
      const text = typeof frame.text === 'string' ? frame.text.trim() : '';
      if (text && text.length <= 2000) {
        this.value = { turnId: tail.turn_id, text };
        changed();
      }
      return;
    }
    // A detached Codex reader can receive a live delta instead of turn/completed.
    const completed =
      main &&
      ((frame.type === 'turn.ended' && frame.turn?.turn_id === tail.turn_id) ||
        (frame.type === 'turns' &&
          frame.history_replay === false &&
          this.running === tail.turn_id &&
          frame.turns?.some((t: { turn_id: string }) => t.turn_id === tail.turn_id)));
    if (this.attempted === tail.turn_id) return;
    this.clear();
    if (!completed) return;
    this.accepting = this.attempted = tail.turn_id;
    if (!entry.client.predictPrompt) return;
    const controller = (this.controller = new AbortController());
    const request = async () => {
      try {
        const result = await entry.client.predictPrompt!(
          entry.device,
          entry.session,
          tail,
          controller.signal,
        );
        if (controller.signal.aborted || typeof result !== 'string') return;
        const text = result.trim();
        if (!text || text.length > 2000) return;
        this.value = { turnId: tail.turn_id, text };
        changed();
      } catch {
        /* Optional suggestions must never interrupt a chat. */
      }
    };
    if (this.settleMs) this.timer = setTimeout(request, this.settleMs);
    else void request();
  }
}

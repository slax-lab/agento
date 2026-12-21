import type { ChatAgent } from '@agento/core/agent';
import type { Frame, Turn } from '@agento/core/kimi';
import { PromptPrediction } from '../prompt-prediction';

// Only the host sees the live native writer. A peer can opt in for its
// subscription, never supply a turn or change a machine's global settings.
export class DesktopSuggestions {
  private readonly token = Symbol();
  private readonly prediction: PromptPrediction;
  private tail?: Turn;
  private enabled = false;
  constructor(
    private api: ChatAgent,
    private session: string,
    settleMs: number,
    private emit: (frame: Frame) => void,
    private device = 'localhost',
  ) {
    this.prediction = new PromptPrediction(settleMs);
  }

  enable(value: boolean) {
    if (this.enabled === value) return;
    this.enabled = value;
    this.clear();
    this.api.setSuggestions?.(this.device, this.session, value, this.token);
  }

  clear() {
    this.tail = undefined;
    this.prediction.clear();
  }

  frame(frame: Frame) {
    if (!this.enabled || frame.session_id !== this.session || (frame.agent_id && frame.agent_id !== 'main'))
      return;
    if (frame.type === 'prompt_suggestion') {
      this.emit(frame);
      return;
    }
    if (!this.api.predictPrompt) return;
    if (
      frame.type === 'turns.removed' ||
      frame.type === 'turns.failed' ||
      (frame.type === 'interaction' && frame.status === 'pending') ||
      (frame.type === 'read_only' && frame.reason)
    )
      return this.clear();
    const turn =
      frame.type === 'turns'
        ? frame.turns?.at(-1)
        : frame.type === 'turn.started' || frame.type === 'turn.ended'
          ? frame.turn
          : undefined;
    if (!turn?.turn_id) return;
    // A single backfilled Codex turn is not a new tail.
    if (frame.type === 'turns' && frame.provider === 'codex' && frame.history_replay === false && !frame.latest_page) return;
    if (frame.history_replay || (frame.type === 'turns' && frame.history_replay !== false)) {
      if (this.tail && this.tail.turn_id !== turn.turn_id) this.clear();
      return;
    }
    if (frame.type === 'turn.ended' && this.tail?.status === 'running' && this.tail.turn_id !== turn.turn_id)
      return;
    // Keep only routing metadata, never an extra copy of transcript or media.
    const { turn_id, turn_number, ordinal, status, outcome, kind } = turn;
    this.tail = { turn_id, turn_number, ordinal, status, outcome, kind, items: [] };
    this.prediction.observe(
      {
        loaded: true,
        status: '已连接',
        capabilities: {},
        conversation: { interactions: [], turns: [this.tail] },
        device: this.device,
        session: this.session,
        client: this.api,
      },
      frame,
      () => {
        const value = this.prediction.value;
        if (value && this.enabled)
          this.emit({
            type: 'prompt_suggestion',
            session_id: this.session,
            turn_id: value.turnId,
            text: value.text,
          });
      },
    );
  }
}

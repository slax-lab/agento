import { ChatSync, applyChatPatch, type ChatPatch } from '@agento/transport/sync';
import { emptyConversation, type Frame } from '@agento/core/kimi';

// Use the existing ordered, authenticated desktop channel. Only diff full
// Codex history pages. Live item events and older page fragments stay native.
export class DesktopTurns {
  private sync = new ChatSync(true);
  private snapshot = emptyConversation();
  private header = '';
  // Hydrated turns arrive independently of the summary page. Keep their
  // diff bases separate so a lightweight status update cannot discard tools.
  private details = new Map<string, DesktopTurns>();
  private detail(id: string) {
    let stream = this.details.get(id);
    if (!stream) {
      stream = new DesktopTurns();
      if (this.details.size >= 6) this.details.delete(this.details.keys().next().value!);
      this.details.set(id, stream);
    }
    return stream;
  }
  encode(
    frame: Frame,
    progressive = false,
  ): { frame?: Frame; header?: object; patch?: ChatPatch; detail?: string } | undefined {
    if (
      progressive &&
      frame.type === 'turns' &&
      frame.provider === 'codex' &&
      frame.history_replay === false &&
      !frame.latest_page &&
      frame.turns.length === 1
    ) {
      const detail = frame.turns[0].turn_id;
      const event = this.detail(detail).encode({ ...frame, latest_page: true });
      if (!event) return;
      return { ...event, detail };
    }
    if (
      frame.type !== 'turns' ||
      frame.provider !== 'codex' ||
      (frame.history_replay === false && !frame.latest_page)
    )
      return { frame };
    const { turns, ...header } = frame;
    const patch = this.sync.next({ ...emptyConversation(), turns });
    const previous = this.header;
    this.header = JSON.stringify(header);
    if (!patch && previous === this.header) return;
    if (patch && 'reset' in patch) return { frame };
    return { header, patch: patch ?? {} };
  }
  receive(frame: Frame, patch?: ChatPatch, detail?: string): Frame {
    if (detail) return { ...this.detail(detail).receive(frame, patch), latest_page: false };
    if (
      frame.type !== 'turns' ||
      frame.provider !== 'codex' ||
      (frame.history_replay === false && !frame.latest_page)
    )
      return frame;
    this.snapshot = patch
      ? applyChatPatch(this.snapshot, patch)
      : { ...emptyConversation(), turns: frame.turns };
    return patch ? { ...frame, turns: this.snapshot.turns } : frame;
  }
}

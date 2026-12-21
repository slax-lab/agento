import { ChatSync, applyChatPatch, type ChatPatch } from '@agento/transport/sync';
import { emptyConversation, type Frame } from '@agento/core/kimi';

// Use the existing ordered, authenticated desktop channel. Only diff full
// Codex history pages. Live item events and older page fragments stay native.
export class DesktopTurns {
  private sync = new ChatSync(true);
  private snapshot = emptyConversation();
  private header = '';
  encode(frame: Frame) {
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
  receive(frame: Frame, patch?: ChatPatch) {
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

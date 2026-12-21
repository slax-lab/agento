import { imageParts } from '../delivery-links.mjs';
import { codexDeliveryPath } from '@agento/core/artifacts';
import type { Frame, Turn } from '@agento/core/kimi';

// File IDs in Kimi are host-wide. Only resolve IDs observed on this peer's
// live subscription, including the pages the peer explicitly loaded.
export class DesktopMedia {
  readonly delivered = new Set<string>();
  private files = new Map<string, boolean>();
  constructor(
    readonly session: string,
    private dsh = false,
  ) {}
  frame(f: Frame) {
    if (f.session_id !== this.session) return;
    if (f.type === 'turns') this.page(f.turns);
    if (f.type === 'turn.started' || f.type === 'turn.ended') this.page([f.turn]);
    if (f.type === 'item.started' || f.type === 'item.ended') this.record(f.turn_id, f.item);
  }
  page(turns: Turn[]) {
    for (const t of turns || []) for (const item of t?.items || []) this.record(t.turn_id, item);
  }
  private record(turn: string, item: Turn['items'][number]) {
    const grant = (path: string) => {
      if (this.delivered.size < 2048 && codexDeliveryPath(path)) this.delivered.add(path);
    };
    if (item?.type === 'assistant_message' && typeof item.text === 'string') imageParts(item.text, '', grant);
    if (
      item?.type === 'tool_call' &&
      item.status === 'ended' &&
      item.name === '查看图片' &&
      typeof item.input_text === 'string'
    )
      grant(item.input_text);
    if (
      item?.type === 'tool_call' &&
      item.status === 'ended' &&
      item.name === '生成图片' &&
      typeof item.output === 'string'
    )
      grant(item.output);
    if (item?.type !== 'user_message' || !Array.isArray(item.attachments)) return;
    for (const a of item.attachments.slice(0, 8)) {
      if (
        typeof a?.file_id !== 'string' ||
        !(this.dsh ? /^[a-zA-Z0-9_.:-]{1,256}$/ : /^f_[a-zA-Z0-9_-]{1,128}$/).test(a.file_id)
      )
        continue;
      this.files.set(JSON.stringify([turn, item.item_id, a.file_id]), a.kind === 'image');
    }
  }
  image(turn: string, item: string, file: string) {
    return this.files.get(JSON.stringify([turn, item, file]));
  }
}

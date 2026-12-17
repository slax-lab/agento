import { attentionOf } from './agent-activity.mjs';

// Follow the same reminders as native session rows, including when a folder
// is collapsed or DSH has only rendered its first page of conversations.
export function folderSignals(ids, list, statuses, archived) {
  let done = false, pending = false, failed = false;
  for (const id of ids) {
    const row = list.byId[id];
    if (!row || archived.has(id) || row.blank || row.parentSessionId ||
        row.origin === 'subagent' || row.origin === 'side') continue;
    const status = statuses.get(id);
    const waiting = status?.pendingInteraction || attentionOf(list, id);
    if (waiting) pending = true;
    if (status?.completionUnread) {
      if (status.completionFailed) failed = true;
      // DSH may still have the previous unread receipt while a new turn
      // is already running. Both feeds must be idle before showing green.
      else if (!waiting && !status.running && !row.running) done = true;
    }
    if (done && pending && failed) break;
  }
  return { done, pending, failed };
}

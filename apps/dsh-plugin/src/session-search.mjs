// DSH 0.4 consumes batches, followed by a single coverage frame. Keep the
// native index's ranking and append only visible, previously unseen sessions.
function* textFields(row, title, records) {
  yield ['title', title];
  yield ['prompt', row.preview];
  yield ['title', row.cwd];
  // A just-created Codex thread may have neither a title nor a preview.
  // Search only text already projected to this client, never raw tool data,
  // hidden routing instructions or a fresh read of every device's history.
  for (let i = (records?.length ?? 0) - 1; i >= 0; i--) {
    const { type, data } = records[i];
    if (type !== 'user/message' && type !== 'assistant/message') continue;
    const content = type === 'user/message' ? data.content : data.message?.content;
    for (const block of content ?? []) {
      if (block.type === 'text') yield [type === 'user/message' ? 'prompt' : 'response', block.text];
    }
  }
}

function match({ row, summary }, id, pattern, records) {
  const title = summary?.projections?.values?.title || row.title;
  for (const [field, value] of textFields(row, title, records)) {
    if (!value) continue;
    const hit = pattern.exec(value);
    if (!hit) continue;
    const offset = Math.max(0, hit.index - 64);
    const start = hit.index - offset;
    const end = start + hit[0].length;
    return {
      sessionId: id,
      ...(title && { title }),
      field,
      snippet: value.slice(offset, offset + end + 96),
      highlights: [{ start, end }],
    };
  }
}

export async function* searchSessions(source, original, request, signal) {
  const seen = new Set(request.seen);
  const archived = request.archived ?? 'exclude';
  let remaining = request.expanded ? 100 : 20;
  await source.preferences.ready;
  for await (const frame of original(request, signal)) {
    signal.throwIfAborted();
    if (frame.type !== 'done') {
      const items = frame.items.filter(item => {
        if (source.hidden(item.sessionId) || seen.has(item.sessionId)) return false;
        seen.add(item.sessionId);
        return true;
      });
      remaining -= items.length;
      if (items.length) yield { ...frame, items };
      continue;
    }
    await source.waitForIndex(undefined, signal);
    signal.throwIfAborted();
    const pattern = new RegExp(request.query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
    const items = [];
    let hasMore = frame.hasMore;
    for (const [id, entry] of source.listed()) {
      if (seen.has(id)) continue;
      if (archived !== 'include' && source.archives.rows.has(id) !== (archived === 'only')) continue;
      const item = match(entry, id, pattern, source.threads.get(id)?.history.records);
      if (!item) continue;
      if (items.length >= remaining) {
        hasMore = true;
        break;
      }
      items.push(item);
      seen.add(id);
    }
    if (items.length) yield { type: 'matches', items };
    signal.throwIfAborted();
    yield { ...frame, hasMore, available: frame.available || items.length > 0 };
    return;
  }
}

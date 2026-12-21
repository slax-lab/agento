import { createHash } from 'node:crypto';
import { sessionId } from './history.mjs';

const family = (p) => (p === 'codex-local' ? 'codex' : p === 'kimi-local' ? 'kimi' : p);
const uuid = /^(?:session[_-])?[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const target = (id) => createHash('sha256').update(id).digest('hex');

// A folder stores only opaque references. Never translate message destinations,
// permissions or credentials when a route changes.
function identity(row, device) {
  const provider = family(row.sourceProvider || row.provider);
  const forwarded = row.provider === 'relay';
  const suffix = forwarded && device.remoteId.split(':').at(-1);
  const origin = forwarded ? (/^[a-f0-9]{64}$/.test(suffix) ? suffix : '') : target(device.id);
  const scoped = origin && sessionId(JSON.stringify([provider, origin, row.remoteId]));
  const global =
    ['kimi', 'codex', 'deepseek'].includes(provider) && uuid.test(row.remoteId)
      ? sessionId(JSON.stringify([provider, row.remoteId]))
      : '';
  return { provider, scoped, global };
}

export function folderRoutes(source, saved) {
  const members = new Set(
    saved.folders?.flatMap((f) => f.members).filter((id) => id.startsWith('agent-connect-')),
  );
  const { folderLinks = {}, ...view } = saved;
  if (!members.size) return view;
  const devices = new Map(source.index.devices.map((d) => [d.id, d]));
  const links = {},
    candidates = new Map(),
    legacy = new Map();
  const oldDevices = [
    ...(source.index.folderDevices || []),
    ...source.index.devices.filter((d) => d.provider !== 'relay'),
  ];
  const missing = new Set([...members].filter((id) => !source.rows.has(id) && !source.archives.rows.has(id)));
  const add = (key, id) => {
    if (key) candidates.set(key, candidates.has(key) ? null : id);
  };
  for (const [id, { row }] of source.listed(true)) {
    const device = devices.get(row.deviceId);
    if (!device || !row.remoteId) continue;
    if (!missing.size && !members.has(id)) continue;
    const ref = identity(row, device);
    if (members.has(id)) links[id] = ref;
    add(ref.scoped, id);
    add(ref.global, id);
    // Pre-upgrade groups only contain the hash of the old three-part key.
    if (missing.size && row.provider === 'relay')
      for (const old of oldDevices) {
        if (family(old.provider) !== ref.provider) continue;
        const key = sessionId(JSON.stringify([old.provider, old.remoteId, row.remoteId]));
        if (missing.has(key))
          legacy.set(key, identity({ provider: old.provider, remoteId: row.remoteId }, old));
      }
  }
  const matches = new Map(),
    claimed = new Map();
  for (const id of missing) {
    const ref = folderLinks[id] || legacy.get(id);
    if (!ref) continue;
    links[id] = ref;
    const next = candidates.has(ref.scoped) ? candidates.get(ref.scoped) : candidates.get(ref.global);
    if (!next || members.has(next)) continue;
    matches.set(id, next);
    claimed.set(next, (claimed.get(next) || 0) + 1);
  }
  if (Object.keys(links).length) view.folderLinks = links;
  if (!matches.size) return view;
  for (const [id, next] of matches) {
    if (claimed.get(next) !== 1) continue;
    links[next] = links[id];
    delete links[id];
  }
  const remap = (ids) => [
    ...new Set(
      ids.map((id) => {
        const next = matches.get(id);
        if (!next || claimed.get(next) !== 1) return id;
        return next;
      }),
    ),
  ];
  view.folders = saved.folders.map((f) => ({ ...f, members: remap(f.members) }));
  if (saved.orders)
    view.orders = Object.fromEntries(
      Object.entries(saved.orders).map(([mode, order]) => [
        mode,
        !order.members
          ? order
          : {
              ...order,
              members: Object.fromEntries(
                Object.entries(order.members).map(([group, ids]) => [group, remap(ids)]),
              ),
            },
      ]),
    );
  return view;
}

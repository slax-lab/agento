// An exception replaces the entire baseline. An empty exception denies access.
export function memberFor(cfg, id) {
  if (!cfg?.enabled || typeof id !== 'string' || !/^ou_[\w-]+$/.test(id)) return;
  const override = cfg.members?.find((m) => m.id === id);
  const allow = override ? override.allow : cfg.defaults;
  if (allow?.length) return { id, allow, name: override?.name || '' };
}

// Legacy clients only understand the shared boolean. Keep that false for
// mixed grants, so a downgrade can never upgrade a read-only Agent.
export type ExtraRights = {
  fileIds?: string[];
  manage?: boolean;
  dispatch?: boolean;
  board?: boolean;
  remoteSchedules?: boolean;
};
export type DesktopGrant = ExtraRights & {
  automation?: boolean;
  write: boolean;
  writeIds?: string[];
  primaryId?: string | null;
} & ({ deviceIds: string[]; deviceId?: never } | { deviceId: string; deviceIds?: never });

export const grantedDevices = (grant: DesktopGrant) => grant.deviceIds ?? [grant.deviceId];

export function canExecute(grant: DesktopGrant, device: string) {
  if (!grantedDevices(grant).includes(device)) return false;
  if (grant.writeIds === undefined) return grant.write === true;
  return Array.isArray(grant.writeIds) && grant.writeIds.includes(device);
}

export function desktopGrant(
  ids: string[],
  legacyWrite: boolean,
  writers?: unknown,
  automation = false,
  rights: ExtraRights = {},
): DesktopGrant {
  const deviceIds = [...new Set(ids)];
  if (!deviceIds.length && !automation) throw Error('请选择要共享的 Agent 或启用自动化管理');
  const extra: ExtraRights & { automation?: boolean } = automation ? { automation: true } : {};
  if (rights.fileIds !== undefined) {
    if (!Array.isArray(rights.fileIds) || rights.fileIds.some((id) => !deviceIds.includes(id)))
      throw Error('文件权限仅限已共享的 Agent');
    extra.fileIds = deviceIds.filter((id) => rights.fileIds!.includes(id));
  }
  if (rights.manage === true) extra.manage = true;
  if (rights.dispatch === true) extra.dispatch = true;
  if (automation && rights.remoteSchedules === true) extra.remoteSchedules = true;
  if (automation && rights.board === true) extra.board = true;
  if (writers === undefined)
    return { ...extra, deviceIds, write: deviceIds.length > 0 && legacyWrite === true };
  if (!Array.isArray(writers) || writers.some((id) => !deviceIds.includes(id)))
    throw Error('只能为本次共享的 Agent 开启执行权限');
  const writeIds = deviceIds.filter((id) => writers.includes(id));
  return {
    ...extra,
    deviceIds,
    writeIds,
    write: deviceIds.length > 0 && writeIds.length === deviceIds.length,
  };
}

export const primary = 'primary';
export const prefix = 'codex-account/';
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Project scoped device IDs back to their owner without relying on a display name.
export function codexDeviceOwner(device: string) {
  if (!device.startsWith(prefix)) return primary;
  const split = device.indexOf('/', prefix.length);
  const id = device.slice(prefix.length, split);
  return split >= 0 && uuid.test(id) && split < device.length - 1 ? id : undefined;
}

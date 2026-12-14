import type { HubDevice } from './hub';

// Older desktops set status=offline while reconnecting the background feed.
// Neither a cached list nor a failed authorization check proves a host is down.
export function deviceOnline(device?: Pick<HubDevice, 'status' | 'reconnecting'>) {
  if (device?.status === 'online') return true;
  if (device?.status === 'offline' && !device.reconnecting) return false;
  return undefined;
}

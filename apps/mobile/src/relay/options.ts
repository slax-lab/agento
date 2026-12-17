import type { DeviceOptions } from '@agento/core/agent';

type Request = (method: string, params: any) => Promise<any>;
const cache = new Map<string, { value: Promise<DeviceOptions>; expires: number }>();
export function deviceActions(request: Request, deviceId: string, refresh = false) {
  const cached = cache.get(deviceId);
  if (cached && !refresh && cached.expires > Date.now()) return cached.value;
  const value = request('deviceOptions', { deviceId, refresh }) as Promise<DeviceOptions>;
  const entry = { value, expires: Date.now() + 60000 };
  cache.set(deviceId, entry);
  value.then(options => {
    if (!options.models?.length) entry.expires = Date.now() + 5000;
  }, () => { if (cache.get(deviceId) === entry) cache.delete(deviceId); });
  return value;
}
export function forgetDeviceActions() { cache.clear(); }

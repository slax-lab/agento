import { deviceOnline } from '@agento/core/presence';
import { agentNames } from '@agento/core/mentions';

export { agentNames };
export function originOf(row, device) {
  const local = device.remoteId === 'localhost';
  const online = deviceOnline(device);
  return {
    local,
    ...(!local && row.remoteId && { sessionId: row.remoteId }),
    // DSH session selectors can omit the top-level agentAvailable flag.
    ...(online !== undefined && { online }),
    ...(device.reconnecting && { reconnecting: true }),
    device: local ? '本机' : device.name || row.provider,
    deviceId: local ? 'localhost' : row.deviceId,
    id: row.deviceId,
    provider: row.provider,
    ...(row.sourceProvider && {sourceProvider:row.sourceProvider}),
    agent: agentNames[row.sourceProvider || row.provider] || row.provider,
  };
}

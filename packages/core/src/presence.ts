import type { HubDevice } from './hub';

// Older desktops set status=offline while reconnecting the background feed.
// Neither a cached list nor a failed authorization check proves a host is down.
export function deviceOnline(device?: Pick<HubDevice, 'status' | 'reconnecting'>) {
  if (device?.status === 'online') return true;
  if (device?.status === 'offline' && !device.reconnecting) return false;
  return undefined;
}

type WriteTarget = Pick<HubDevice, 'status' | 'access' | 'reconnecting' | 'browseOnly'>;
export function writeBlock(d?: WriteTarget) {
  if (d?.browseOnly) return '此配对只允许浏览，请在共享端为该 Agent 开启执行权限';
  if (d?.reconnecting) return '设备重连中，消息尚未发送';
  if (d?.access !== 'ready' || d.status !== 'online') return '目标设备未就绪，请检查连接和配对状态';
}
export function requireWritable(d?: WriteTarget): asserts d is WriteTarget {
  const message = writeBlock(d);
  if (message) throw Error(message);
}

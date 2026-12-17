import type { DeviceQuota } from '@agento/core/quota';
import { agentName, deviceName } from '../presentation';
import { Row } from './form';
export function Quota({ row }: { row: DeviceQuota }) {
  const title = `${agentName(row.provider)} · ${row.accountName || deviceName(row.deviceName)}`;
  return <Row title={title} detail={row.windows.map(w => `${w.label} 剩余 ${Math.round(w.remainingPercent)}%`).concat(row.balances.map(b => `${b.label} ${b.amount}`)).join('  ') || row.error || row.note} />;
}

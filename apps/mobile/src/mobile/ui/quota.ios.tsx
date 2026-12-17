import { Gauge, HStack, ProgressView, Text, VStack } from '@expo/ui/swift-ui';
import { font, foregroundStyle, gaugeStyle, tint } from '@expo/ui/swift-ui/modifiers';
import type { DeviceQuota } from '@agento/core/quota';
import { agentName, deviceName } from '../presentation';
const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });
export function Quota({ row }: { row: DeviceQuota }) {
  const title = `${agentName(row.provider)} · ${row.accountName || deviceName(row.deviceName)}`;
  return <VStack alignment="leading" spacing={8}>
    <HStack spacing={6}><Text modifiers={[font({ weight: 'medium' })]}>{title}</Text>{row.plan ? <Text modifiers={[font({ size: 13 }), secondary]}>{row.plan}</Text> : <></>}</HStack>
    {row.status === 'loading' ? <ProgressView /> : <></>}
    {row.windows.map(w => <Gauge key={w.id} value={w.remainingPercent / 100} modifiers={[gaugeStyle('linearCapacity'), tint(w.remainingPercent < 15 ? 'red' : w.remainingPercent < 40 ? 'orange' : 'green')]}>
      <Text modifiers={[font({ size: 13 })]}>{`${w.label} · 剩余 ${Math.round(w.remainingPercent)}%${w.resetsAt ? ` · ${relativeReset(w.resetsAt)}重置` : ''}`}</Text>
    </Gauge>)}
    {row.balances.map(b => <Text key={b.label} modifiers={[font({ size: 13 }), secondary]}>{`${b.label}：${b.amount}${b.unit ? ' ' + b.unit : ''}`}</Text>)}
    {row.error || row.note ? <Text modifiers={[font({ size: 12 }), secondary]}>{row.error || row.note || ''}</Text> : <></>}
  </VStack>;
}
function relativeReset(at: string) { const ms = Date.parse(at) - Date.now(); if (!Number.isFinite(ms) || ms <= 0) return ''; const h = Math.round(ms / 3600000); return h < 1 ? `${Math.max(1, Math.round(ms / 60000))} 分钟后` : h < 48 ? `${h} 小时后` : `${Math.round(h / 24)} 天后`; }

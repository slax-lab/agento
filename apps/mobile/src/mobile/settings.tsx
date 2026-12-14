import { useCallback, useEffect, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { Stack, router } from 'expo-router';
import Constants from 'expo-constants';
import { Gauge, HStack, ProgressView, Text, VStack } from '@expo/ui/swift-ui';
import { font, foregroundStyle, gaugeStyle, tint } from '@expo/ui/swift-ui/modifiers';
import type { DeviceQuota } from '@agento/core/quota';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage, relayServer } from '@agento/transport/protocol';
import { agentName, deviceName, relativeTime } from './presentation';
import { Action, Group, Row, Sheet, Value } from './ui/form';
import { success } from './ui/haptics';
import { forgetDeviceActions } from './session-actions';

const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });
function Quota({ row }: { row: DeviceQuota }) {
  const title = `${agentName(row.provider)} · ${row.accountName || deviceName(row.deviceName)}`;
  if (Platform.OS !== 'ios') return <Row title={title} detail={row.windows.map(w => `${w.label} 剩余 ${Math.round(w.remainingPercent)}%`).concat(row.balances.map(b => `${b.label} ${b.amount}`)).join('  ') || row.error || row.note} />;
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

export default function Settings() {
  const { credentials, request, reconnect, forget } = useRelay();
  const status = useRelayState(s => s.status), online = useRelayState(s => s.connected && s.online), devices = useRelayState(s => s.snapshot.devices);
  const features = useRelayState(s => s.workspace.features), tasks = useRelayState(s => s.workspace.dispatchTasks), pushed = useRelayState(s => s.quotas);
  const [quotas, setQuotas] = useState<DeviceQuota[] | null>(null), [loading, setLoading] = useState(false);
  const quotaSupported = features.includes('quotas');
  const loadQuotas = useCallback(async (refresh: boolean) => { setLoading(true); try { const v = await request('quotas', { refresh }); setQuotas(v?.rows || []); } catch { setQuotas([]); } finally { setLoading(false); } }, [request]);
  useEffect(() => {
    if (!online || !quotaSupported) return;
    let live = true;
    void request('quotas', { refresh: false }).then(v => { if (live) setQuotas(v?.rows || []); }, () => { if (live) setQuotas([]); });
    return () => { live = false; };
  }, [online, quotaSupported, request]);
  const rows = pushed.length ? pushed : quotas || [];
  const unpair = () => Alert.alert('取消与这台 Mac 的配对？', '手机会删除连接凭据，Mac 上的对话不受影响。之后需要重新扫码。', [{ text: '取消', style: 'cancel' }, { text: '取消配对', style: 'destructive', onPress: () => void forget().then(() => { forgetDeviceActions(); success(); router.dismissAll(); }, e => Alert.alert('操作失败', errorMessage(e))) }]);
  const describe = (id: string, name: string, current: string) => Platform.OS === 'ios' && Alert.prompt(`描述 ${name}`, '主 Agent 调度任务时会参考这段描述。', [{ text: '取消', style: 'cancel' }, { text: '保存', onPress: (v?: string) => void request('describeDevice', { deviceId: id, description: (v || '').slice(0, 500) }).then(success, e => Alert.alert('无法保存', errorMessage(e))) }], 'plain-text', current);
  const descriptions = useRelayState(s => s.workspace.descriptions);
  return <>
    <Stack.Screen options={{ title: '设置' }} />
    <Stack.Toolbar placement="right"><Stack.Toolbar.Button variant="done" onPress={() => router.back()}>完成</Stack.Toolbar.Button></Stack.Toolbar>
    <Sheet>
      <Group title="Mac" footer="手机通过这台 Mac 访问 Agent。账号登录、主机配对和权限设置在 Mac 客户端完成。">
        <Value label="名称">{credentials?.hostName || '—'}</Value>
        <Value label="状态">{online ? '已连接' : status}</Value>
        {!online && <Action title="重新连接" icon="arrow.clockwise" onPress={reconnect} />}
      </Group>
      <Group title="Agent 与设备" footer={devices.some(d => d.access !== 'ready') ? '等待配对的设备需要先在 Mac 客户端完成配对。' : undefined}>
        {devices.length ? devices.map(d => <Row key={d.id} title={`${agentName(d.provider)} · ${deviceName(d.name)}`} detail={d.error || descriptions[d.id] || undefined} value={d.access === 'pairing-required' ? '待配对' : d.access !== 'ready' || d.reconnecting || d.status === 'unknown' ? '待核验' : d.status === 'online' ? '在线' : '离线'}
          onPress={d.access === 'ready' ? () => Alert.alert(`${agentName(d.provider)} · ${deviceName(d.name)}`, d.error || (d.syncedAt ? `上次同步 ${relativeTime(d.syncedAt)}` : undefined), [
            ...(d.error ? [{ text: '重新连接', onPress: () => void request('retryDevice', { id: d.id }).catch(e => Alert.alert('无法连接', errorMessage(e))) }] : []),
            ...(features.includes('describeDevice') && Platform.OS === 'ios' ? [{ text: '编辑描述', onPress: () => describe(d.id, deviceName(d.name), descriptions[d.id] || '') }] : []),
            { text: '关闭', style: 'cancel' as const },
          ]) : undefined} />) : <Row title={online ? '没有接入的 Agent' : '等待 Mac 连接'} />}
        {online && <Action title="刷新" icon="arrow.clockwise" onPress={() => void request('refresh').catch(() => {})} />}
      </Group>
      {quotaSupported && online && <Group title="额度" footer="同一账号在多台设备上的额度只显示一份。">
        {rows.length ? rows.map(r => <Quota key={r.id} row={r} />) : <Row title={loading ? '正在读取…' : '没有额度信息'} />}
        <Action title={loading ? '正在刷新…' : '刷新额度'} icon="arrow.clockwise" disabled={loading} onPress={() => void loadQuotas(true)} />
      </Group>}
      {!!tasks.length && <Group title="调度">
        <Row title="调度任务" value={String(tasks.length)} chevron onPress={() => router.push('/tasks')} />
      </Group>}
      <Group title="中转" footer="所有数据经 TLS 加密，由此服务器转发，不在服务器上保存对话内容。">
        <Value label="服务器">{relayServer().replace('https://', '')}</Value>
        <Value label="版本">{Constants.expoConfig?.version || '—'}</Value>
      </Group>
      <Group>
        <Action title="取消与这台 Mac 的配对" icon="rectangle.portrait.and.arrow.right" destructive onPress={unpair} />
      </Group>
    </Sheet>
  </>;
}

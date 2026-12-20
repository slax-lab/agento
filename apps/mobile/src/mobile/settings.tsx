import { sourceAgent } from '@agento/core/agent-profiles';
import { ReminderOptions } from "./notifications";
import { useCallback, useEffect, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { Stack, router } from 'expo-router';
import Constants from 'expo-constants';
import { Quota } from './ui/quota';
import type { DeviceQuota } from '@agento/core/quota';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage, relayServer } from '@agento/transport/protocol';
import { agentName, deviceName, relativeTime } from './presentation';
import { Action, Group, Row, Sheet, Value } from './ui/form';
import { success } from './ui/haptics';
import { forgetDeviceActions } from './session-actions';

export default function Settings() {
  const { hosts, switchHost, credentials, request, reconnect, forget } = useRelay();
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
        {hosts.map(h => <Row key={h.hostId} title={h.hostName} detail={h.hostId.slice(-6)}
          value={h.hostId === credentials?.hostId ? '当前' : '切换'}
          onPress={h.hostId === credentials?.hostId ? undefined : () => void switchHost(h.hostId).then(() => router.dismissAll(), e => Alert.alert('无法切换', errorMessage(e)))} />)}
        <Action title="扫码添加 Mac" icon="qrcode" onPress={() => router.push('/pair')} />
        <Value label="状态">{online ? '已连接' : status}</Value>
        {!online && <Action title="重新连接" icon="arrow.clockwise" onPress={reconnect} />}
      </Group>
      <Group title="Agent 与设备" footer={devices.some(d => d.access !== 'ready') ? '等待配对的设备需要先在 Mac 客户端完成配对。' : undefined}>
        {devices.length ? devices.map(d => <Row key={d.id} title={`${agentName(sourceAgent(d))} · ${deviceName(d.name)}`} detail={d.error || descriptions[d.id] || undefined} value={d.access === 'pairing-required' ? '待配对' : d.access !== 'ready' || d.reconnecting || d.status === 'unknown' ? '待核验' : d.status === 'online' ? '在线' : '离线'}
          onPress={d.access === 'ready' ? () => Alert.alert(`${agentName(sourceAgent(d))} · ${deviceName(d.name)}`, d.error || (d.syncedAt ? `上次同步 ${relativeTime(d.syncedAt)}` : undefined), [
            ...(d.error ? [{ text: '重新连接', onPress: () => void request('retryDevice', { id: d.id }).catch(e => Alert.alert('无法连接', errorMessage(e))) }] : []),
            ...(features.includes('describeDevice') && Platform.OS === 'ios' ? [{ text: '编辑描述', onPress: () => describe(d.id, deviceName(d.name), descriptions[d.id] || '') }] : []),
            { text: '关闭', style: 'cancel' as const },
          ]) : undefined} />) : <Row title={online ? '没有接入的 Agent' : '等待 Mac 连接'} />}
        {online && <Action title="刷新" icon="arrow.clockwise" onPress={() => void request('refresh').catch(() => {})} />}
      </Group>
      <ReminderOptions />
      {quotaSupported && online && <Group title="余额" footer="同一账号在多台设备上的额度只显示一份。">
        {rows.length ? rows.map(r => <Quota key={r.id} row={r} />) : <Row title={loading ? '正在读取…' : '没有额度信息'} />}
        <Action title={loading ? '正在刷新…' : '刷新额度'} icon="arrow.clockwise" disabled={loading} onPress={() => void loadQuotas(true)} />
      </Group>}
      {features.includes('kanban')&&<Group title="工作台">
        <Row title="自动任务与审批" chevron onPress={()=>router.push('/operations')}/>
        {features.includes('forwarding')&&<Row title="电脑转发" chevron onPress={()=>router.push({pathname:'/operations',params:{view:'forwarding'}})}/>}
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

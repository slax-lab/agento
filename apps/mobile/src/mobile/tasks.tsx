import { FlatList, Pressable, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRelayState } from '../relay/context';
import { deviceName, projectName, relativeTime } from './presentation';
import { AgentIcon } from './ui/agent-icon';
import { Empty } from './ui/empty';
import { color } from './theme';

const labels: Record<string, string> = { submitting: '正在提交', accepted: '已接收', running: '进行中', needs_attention: '需要处理', completed: '已完成', failed: '失败', stopped: '已停止', unknown: '等待确认' };
// Tasks a lead Agent dispatched to other devices through the Mac.
export default function Tasks() {
  const { source } = useLocalSearchParams<{ source?: string }>();
  const all = useRelayState(s => s.workspace.dispatchTasks), rows = all.filter(r => !source || r.source === source).slice().reverse();
  return <>
    <Stack.Screen options={{ title: source ? '本对话的调度' : '调度任务', headerLargeTitleEnabled: !source }} />
    <FlatList data={rows} keyExtractor={r => r.id} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
      ListEmptyComponent={<Empty icon="branch" title="还没有调度任务" detail="主 Agent 把任务派给其他设备后，这里会显示执行设备、原因与结果。" />}
      renderItem={({ item }) => <Pressable disabled={!item.taskId} onPress={() => router.push({ pathname: '/chat/[key]', params: { key: item.taskId! } })} style={({ pressed }) => ({ padding: 14, borderRadius: 16, backgroundColor: color.surface, gap: 8, opacity: pressed ? 0.6 : 1 })}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><AgentIcon provider={item.provider} size={24} /><Text style={{ flex: 1, fontSize: 15, fontWeight: '600', color: color.label }} numberOfLines={1}>{deviceName(item.deviceName)}</Text><Text style={{ fontSize: 13, color: item.status === 'failed' ? color.red : item.status === 'completed' ? color.green : color.tint }}>{labels[item.status] || item.status}</Text></View>
        <Text selectable style={{ fontSize: 15, lineHeight: 21, color: color.label }}>{item.prompt}</Text>
        {!!item.reason && <Text style={{ fontSize: 13, color: color.secondary }}>原因：{item.reason}</Text>}
        {!!item.summary && <Text selectable style={{ fontSize: 14, lineHeight: 20, color: color.secondary }}>{item.summary}</Text>}
        {!!item.error && <Text style={{ fontSize: 13, color: color.red }}>{item.error}</Text>}
        <Text style={{ fontSize: 12, color: color.tertiary }}>{projectName(item.cwd)} · {relativeTime(new Date(item.updatedAt).toISOString())}</Text>
      </Pressable>} />
  </>;
}

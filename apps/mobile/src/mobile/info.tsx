import { useEffect, useMemo, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Section, Text, TextField, useNativeState } from '@expo/ui/swift-ui';
import { onSubmit, submitLabel } from '@expo/ui/swift-ui/modifiers';
import { activity } from '@agento/core/activity';
import type { DeviceOptions } from '@agento/core/agent';
import { composerModel, effortName } from './ui/composer-menu-types';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { agentName, deviceName, projectName, relativeTime } from './presentation';
import { deviceActions, runSessionAction } from './session-actions';
import { Action, Group, Row, Sheet, Value } from './ui/form';
import { Empty } from './ui/empty';
import { success } from './ui/haptics';

const progress: Record<string, string> = {
  running: '进行中', in_progress: '进行中', inProgress: '进行中', pending: '等待中', completed: '已完成',
  failed: '失败', ended: '已结束', stopped: '已停止', cancelled: '已取消', interrupted: '已中断',
};
type MCP = { supported: boolean; dispatch: boolean; servers: { name: string; status: string; tools: number }[] };
// Conversation details and management, presented as a form sheet over the chat.
export default function ConversationInfo() {
  const { key = '', rename } = useLocalSearchParams<{ key: string; rename?: string }>();
  const { request } = useRelay();
  const session = useRelayState(s => s.snapshot.sessions.find(x => x.id === key)), device = useRelayState(s => s.snapshot.devices.find(d => d.id === session?.deviceId));
  const conversation = useRelayState(s => s.key === key ? s.conversation : null), caps = useRelayState(s => s.key === key ? s.capabilities : null);
  const features = useRelayState(s => s.workspace.features), allTasks = useRelayState(s => s.workspace.dispatchTasks), online = useRelayState(s => s.connected && s.online);
  const { children, jobs } = useMemo(() => conversation ? activity(conversation) : { children: [], jobs: [] }, [conversation]);
  const tasks = useMemo(() => allTasks.filter(t => t.source === key), [allTasks, key]);
  const [options, setOptions] = useState<DeviceOptions | null>(null), [mcp, setMCP] = useState<MCP | null>(null);
  const active = composerModel(caps?.models.length ? caps.models : options?.models || [],
    conversation?.model ? conversation : { model: options?.defaults?.model, effort: conversation?.effort || options?.defaults?.effort });
  const title = useNativeState(session?.title || ''), [draftTitle, setDraftTitle] = useState(session?.title || '');
  useEffect(() => { if (!session || !online) return; let live = true; void deviceActions(request, session.deviceId).then(v => { if (live) setOptions(v); }, () => {});
    if (features.includes('mcpStatus')) void request('mcpStatus', { key }).then(v => { if (live) setMCP(v); }, () => {}); return () => { live = false; }; }, [session?.deviceId, online]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!session) return <Empty icon="chat" title="对话已不存在" detail="它可能已在 Mac 上被删除或归档。" />;
  const act = (action: 'read' | 'archive' | 'delete' | 'fork' | 'rename') => runSessionAction(request, session, action, (t, e) => Alert.alert(t, errorMessage(e)), (a, result) => {
    if (a === 'archive' || a === 'delete') router.dismissAll();
    else if (a === 'fork') router.replace({ pathname: '/chat/[key]', params: { key: result.id } });
  });
  const saveTitle = () => { const v = draftTitle.trim(); if (!v || v === session.title) return; void request('sessionAction', { key, action: 'rename', value: v }).then(success, e => Alert.alert('无法重命名', errorMessage(e))); };
  const actions = options?.actions || [], usage = conversation?.context;
  return <>
    <Stack.Screen options={{ title: '对话信息' }} />
    <Stack.Toolbar placement="right"><Stack.Toolbar.Button variant="done" onPress={() => router.back()}>完成</Stack.Toolbar.Button></Stack.Toolbar>
    <Sheet>
      <Section title="标题">
        {actions.includes('rename') ? <TextField text={title} onTextChange={setDraftTitle} autoFocus={rename === '1'} modifiers={[onSubmit(saveTitle), submitLabel('done')]} onFocusChange={f => { if (!f) saveTitle(); }} placeholder="对话标题" /> : <Text>{session.title || '新对话'}</Text>}
      </Section>
      <Group title="概览">
        <Value label="Agent">{agentName(session.provider)}</Value>
        <Value label="设备">{deviceName(device?.name || '') || '—'}</Value>
        <Value label="项目">{projectName(session.cwd)}</Value>
        {!!active.title && <Value label="模型">{active.title}</Value>}
        {!!active.effort && <Value label="思考强度">{effortName(active.effort)}</Value>}
        {!!conversation?.permission && <Value label="权限">{caps?.permissions?.find(p => p.id === conversation.permission)?.name || conversation.permission}</Value>}
        {usage && usage.total > 0 && <Value label="上下文">{`${Math.round(usage.used / 1000)}k / ${Math.round(usage.total / 1000)}k${usage.estimated ? '（估算）' : ''}`}</Value>}
        <Value label="最近活动">{relativeTime(session.updatedAt) || '—'}</Value>
        <Row title="目录" detail={session.cwd} />
      </Group>
      {!!children.length && <Group title={`协作 Agent · ${children.length}`}>
        {children.map(c => <Row key={c.id} title={c.role || c.path || c.id} value={progress[c.status] || c.status} detail={[c.model, c.message || c.prompt].filter(Boolean).join(' · ')} />)}
      </Group>}
      {!!jobs.length && <Group title={`后台任务 · ${jobs.filter(j => j.active).length} 进行中`}>
        {jobs.map(j => <Row key={j.id} title={j.command || j.kind || j.task} value={progress[j.status] || j.status} detail={[j.owner === 'main' ? '' : j.owner, j.message].filter(Boolean).join(' · ')} />)}
      </Group>}
      {!!conversation?.plan?.length && <Group title={`任务计划 · ${conversation.plan.filter((p: any) => p.status === 'completed').length}/${conversation.plan.length}`}>
        {conversation.plan.map((p: any, i: number) => <Row key={i} icon={p.status === 'completed' ? 'checkmark.circle.fill' : p.status === 'in_progress' ? 'circle.dotted' : 'circle'} title={String(p.step || p.title || p.content || '')} />)}
      </Group>}
      {mcp && (mcp.servers.length > 0 || mcp.dispatch) && <Group title="MCP 工具" footer={mcp.dispatch ? '这个对话是主 Agent，可以把任务调度到其他设备。' : undefined}>
        {mcp.servers.map(s => <Row key={s.name} title={s.name} value={`${s.tools} 个工具`} detail={s.status} />)}
      </Group>}
      {!!tasks.length && <Group title="本对话的调度"><Row title="查看调度任务" value={String(tasks.length)} chevron onPress={() => router.push({ pathname: '/tasks', params: { source: key } })} /></Group>}
      <Group title="管理" footer={session.isRunning ? '任务进行中，停止后才能归档、删除或复制。' : undefined}>
        <Action title={session.unread ? '标记为已读' : '标记为未读'} icon={session.unread ? 'envelope.open' : 'envelope.badge'} onPress={() => act('read')} />
        {actions.includes('fork') && <Action title="复制为新对话" icon="arrow.triangle.branch" disabled={session.isRunning} onPress={() => act('fork')} />}
        {actions.includes('archive') && <Action title="归档" icon="archivebox" disabled={session.isRunning} onPress={() => act('archive')} />}
        {actions.includes('delete') && <Action title="删除对话" icon="trash" destructive disabled={session.isRunning} onPress={() => act('delete')} />}
        {Platform.OS !== 'ios' && actions.includes('rename') && <Action title="保存标题" onPress={saveTitle} />}
      </Group>
    </Sheet>
  </>;
}

import { SessionTools, ToolDetail } from './remote-tools';
import { agentProfile } from '@agento/core/agent-profiles';
import { useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { ChoiceSheet } from './ui/choice';
import { TitleField } from './ui/title-field';
import {outputs} from './workflow';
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
import { SessionKanban } from './kanban';

function SessionOutputs({session}:{session:string}){
  const {request}=useRelay();
  const [page,setPage]=useState<{cursor?:string;rows:{name:string;id:string;description:string;download:boolean}[]}>();
  const [busy,setBusy]=useState(false);
  async function more(){
    setBusy(true);
    try{
      const next=await request('sessionOutput',{key:session,cursor:page?.cursor});
      setPage({...next,rows:[...(page?.rows||[]),...next.rows]});
    }catch(e){Alert.alert('读取产物失败',errorMessage(e))}finally{setBusy(false)}
  }
  return <Group title="会话产物">
    {page?.rows.map(item=><Row key={item.id} title={item.name} detail={item.description} disabled={!item.download}
      onPress={item.download?()=>router.push({pathname:'/artifact',params:{key:session,path:item.name,output:item.id}}):undefined}/>)}
    {page&&!page.rows.length&&<Row title="暂无产物"/>}
    {(!page||page.cursor)&&<Row title={busy?'正在读取…':page?'加载更多':'查看会话产物'} disabled={busy} onPress={()=>void more()}/>}
  </Group>
}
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
  const cwd=session?.cwd||'', history=conversation?.turns;
  const files=useMemo(()=>outputs(history||[],cwd),[history,cwd]);
  const sidebar = useRelayState(s => s.sidebar);
  const [selectFolder, setSelectFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const pinned = sidebar?.pins.includes(key);
  const folder = sidebar?.folders.find(f => f.members.includes(key));
  const organize = (change: object) => void request('sidebar', { key, ...change })
    .then(() => { success(); setFolderName(''); }, e => Alert.alert('整理失败', errorMessage(e)));
  const [options, setOptions] = useState<DeviceOptions | null>(null), [mcp, setMCP] = useState<MCP | null>(null);
  const active = composerModel(caps?.models.length ? caps.models : options?.models || [],
    conversation?.model ? conversation : { model: options?.defaults?.model, effort: conversation?.effort || options?.defaults?.effort });
  const diffs = conversation?.diffs;
  const turns = conversation?.turns;
  const changes = useMemo(() => {
    const patches={...diffs};
    for(const t of turns||[])if(!patches[t.turn_id]&&t.items.some(i=>i.outcome==='completed'&&(i.acpDiffs?.length||i.changes?.length)))patches[t.turn_id]='查看文件改动';
    const positions = new Map(turns?.map(t => [t.turn_id, t.ordinal]));
    return Object.entries(patches).filter(([, diff]) => diff.trim()).map(([turn, diff]) => ({
      turn, ordinal: positions.get(turn), detail: diff.slice(0, 200).split('\n', 1)[0],
    })).sort((a, b) => (b.ordinal ?? -1) - (a.ordinal ?? -1));
  }, [diffs, turns]);
  const [title, setDraftTitle] = useState<string>();
  useEffect(() => { if (!session || !online) return; let live = true; void deviceActions(request, session.deviceId).then(v => { if (live) setOptions(v); }, () => {});
    if (features.includes('mcpStatus')) void request('mcpStatus', { key }).then(v => { if (live) setMCP(v); }, () => {}); return () => { live = false; }; }, [session?.deviceId, online]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!session) return <Empty icon="chat" title="对话已不存在" detail="它可能已在 Mac 上被删除或归档。" />;
  const act = (action: 'read' | 'archive' | 'delete' | 'fork' | 'rename') => runSessionAction(request, session, action, (t, e) => Alert.alert(t, errorMessage(e)), (a, result) => {
    if (a === 'archive' || a === 'delete') router.dismissAll();
    else if (a === 'fork') router.replace({ pathname: '/chat/[key]', params: { key: result.id } });
  });
  const saveTitle = () => { const v = title?.trim(); if (!v || v === session.title) return; void request('sessionAction', { key, action: 'rename', value: v }).then(success, e => Alert.alert('无法重命名', errorMessage(e))); };
  const remoteTools = online && features.includes('sessionTools');
  const protocol = agentProfile(session).protocol;
  const workspaceDiff = online && features.includes('workspaceDiff') && caps?.workspaceDiff && session.cwd?.startsWith('/');
  const idle = online && caps && !caps.readOnly && !conversation?.interactions.length && !conversation?.turns.some(t => t.status === 'running');
  const tools = (['review', 'compact'] as const).filter(op => idle && features.includes(op) && caps?.[op]);
  const actions = options?.actions || [], usage = conversation?.context;
  return <>
    <Stack.Screen options={{ title: '对话信息' }} />
    <Stack.Toolbar placement="right"><Stack.Toolbar.Button variant="done" onPress={() => router.back()}>完成</Stack.Toolbar.Button></Stack.Toolbar>
    <Sheet>
      {!!conversation?.plan?.length && <Group title={`任务计划 · ${conversation.plan.filter((p: any) => p.status === 'completed').length}/${conversation.plan.length}`}>
        {conversation.plan.map((p: any, i: number) => <Row key={i} value={p.status === 'in_progress' ? '进行中' : undefined} icon={p.status === 'completed' ? 'checkmark.circle.fill' : p.status === 'in_progress' ? 'circle.dotted' : 'circle'} title={String(p.step || p.title || p.content || '')} />)}
      </Group>}
      {online && features.includes('kanban') && <SessionKanban key={key} session={key} />}
      {online&&features.includes('sessionOutput')&&caps?.nativeActions?.includes('artifacts')&&<SessionOutputs key={key} session={key}/>}
      {!!files.length&&features.includes('artifact')&&<Group title="产物与修改文件">
        {files.map(path=><Row key={path} title={path.split('/').at(-1)||path} detail={path} chevron onPress={()=>router.push({pathname:'/artifact',params:{key,path}})}/>)}
      </Group>}
      {remoteTools&&<SessionTools key={key} session={key} actions={[...(caps?.nativeActions||[]),...(caps?.nativeQueue?['queue']:[])]}/>}
      {!!children.length && <Group title={`协作 Agent · ${children.length}`}>
        {children.map(c => <ToolDetail key={key+c.id} session={key} query={remoteTools&&['codex','kimi','dsh'].includes(protocol)?{op:'child',child:c.id}:undefined} title={c.role || c.path || c.id} value={progress[c.status] || c.status} detail={[c.model, c.message || c.prompt].filter(Boolean).join(' · ')} />)}
      </Group>}
      {!!jobs.length && <Group title={`后台任务 · ${jobs.filter(j => j.active).length} 进行中`}>
        {jobs.map(j => <ToolDetail key={key+j.id} session={key} query={remoteTools&&j.active&&(protocol==='kimi'||device?.nativeHost)&&!caps?.readOnly?{op:'job',id:j.id}:undefined} title={j.command || j.kind || j.task} value={progress[j.status] || j.status} detail={[j.owner === 'main' ? '' : j.owner, j.message].filter(Boolean).join(' · ')} />)}
      </Group>}
      {(!!changes.length || !!workspaceDiff) && <Group title="文件改动">
        {workspaceDiff && <Row title="工作区改动" detail={session.cwd} chevron
          onPress={() => router.push({ pathname: '/changes', params: { key, workspace: '1' } })} />}
        {changes.map(({ turn, ordinal, detail }) => <Row key={turn} title={ordinal == null ? turn : '第 ' + (ordinal + 1) + ' 轮'} detail={detail} icon="chevron.left.forwardslash.chevron.right" chevron
          onPress={() => router.push({ pathname: '/changes', params: { key, turn } })} />)}
      </Group>}
      {!!tools.length && <Group title="会话工具">
        {tools.map(op => {
          const label = op === 'review' ? '审查未提交的改动' : '压缩上下文';
          return <Action key={op} title={label} onPress={() => Alert.alert(label, '由当前 Agent 执行，可能消耗模型额度。', [
            { text: '取消', style: 'cancel' }, { text: '继续', onPress: () => void request(op, { key }).then(() => {
              success(); router.back();
            }, e => Alert.alert('操作失败', errorMessage(e))) },
          ])} />;
        })}
      </Group>}
      <Group title="标题">
        {actions.includes('rename') ? <TitleField value={title ?? session.title} change={setDraftTitle} focus={rename === '1'} /> : <Row title={session.title || '新对话'} />}
        {actions.includes('rename') && !!title?.trim() && title.trim() !== session.title && <Action title="保存标题" onPress={saveTitle} />}
      </Group>
      <Group title="概览">
        <Value label="Agent">{agentName(session.sourceProvider || session.provider)}</Value>
        <Value label="设备">{deviceName(device?.name || '') || '—'}</Value>
        <Value label="项目">{projectName(session.cwd)}</Value>
        {!!active.title && <Value label="模型">{active.title}</Value>}
        {!!active.effort && <Value label="思考强度">{effortName(active.effort)}</Value>}
        {!!conversation?.permission && <Value label="权限">{caps?.permissions?.find(p => p.id === conversation.permission)?.name || conversation.permission}</Value>}
        {usage && usage.total > 0 && <Value label="上下文">{`${Math.round(usage.used / 1000)}k / ${Math.round(usage.total / 1000)}k${usage.estimated ? '（估算）' : ''}`}</Value>}
        <Value label="最近活动">{relativeTime(session.updatedAt) || '—'}</Value>
        <Row title="目录" detail={session.cwd} />
        {!!session.remoteId && <Row title="复制原始会话 ID" icon="doc.on.doc" detail={session.remoteId} onPress={() => void Clipboard.setStringAsync(session.remoteId).then(() => { success(); Alert.alert('已复制会话 ID'); }, e => Alert.alert('复制失败', errorMessage(e)))} />}
      </Group>
      {mcp && (mcp.servers.length > 0 || mcp.dispatch) && <Group title="MCP 工具" footer={mcp.dispatch ? '这个对话是主 Agent，可以把任务调度到其他设备。' : undefined}>
        {mcp.servers.map(s => <Row key={s.name} title={s.name} value={`${s.tools} 个工具`} detail={s.status} />)}
      </Group>}
      {!!tasks.length && <Group title="本对话的调度"><Row title="查看调度任务" value={String(tasks.length)} chevron onPress={() => router.push({ pathname: '/tasks', params: { source: key } })} /></Group>}
      {online && sidebar && features.includes('sidebar') && <Group title="整理对话" footer="与这台 Mac 的 DSH 同步。置顶对话优先显示，取消置顶后仍保留文件夹归属。">
        <Action icon="pin" title={pinned ? '取消置顶' : '置顶对话'} onPress={() => organize({ action: 'pin', pinned: !pinned })} />
        {folder && <Action icon="pin" title={(folder.pinned ? '取消置顶文件夹 · ' : '置顶文件夹 · ') + folder.name} onPress={() => organize({ action: 'folderPin', id: folder.id, pinned: !folder.pinned })} />}
        {folder && <Action title={'移出 ' + folder.name} onPress={() => organize({ action: 'move' })} />}
        {sidebar.folders.some(f => f.id !== folder?.id) && <Action icon="folder" title={folder ? '移到其他文件夹' : '移入文件夹'} onPress={() => setSelectFolder(true)} />}
        <TitleField key={folder?.id || 'none'} placeholder="新文件夹名称" value={folderName} change={setFolderName} focus={false} />
        <Action title="新建文件夹并移入" disabled={!folderName.trim()} onPress={() => organize({ action: 'create', name: folderName })} />
      </Group>}
      <Group title="管理" footer={session.isRunning ? '任务进行中，停止后才能归档、删除或复制。' : undefined}>
        <Action title={session.unread ? '标记为已读' : '标记为未读'} icon={session.unread ? 'envelope.open' : 'envelope.badge'} onPress={() => act('read')} />
        {actions.includes('fork') && <Action title="复制为新对话" icon="arrow.triangle.branch" disabled={session.isRunning} onPress={() => act('fork')} />}
        {actions.includes('archive') && <Action title="归档" icon="archivebox" disabled={session.isRunning} onPress={() => act('archive')} />}
        {actions.includes('delete') && <Action title="删除对话" icon="trash" destructive disabled={session.isRunning} onPress={() => act('delete')} />}

      </Group>
    </Sheet>
    {selectFolder && sidebar && <ChoiceSheet title="选择文件夹" rows={sidebar.folders.filter(f => f.id !== folder?.id)
      .map(f => ({ id: f.id, label: f.name, detail: (f.pinned ? '置顶 · ' : '') + f.members.length + ' 条对话' }))}
      close={() => setSelectFolder(false)} onSelect={id => organize({ action: 'move', id })} />}
  </>;
}

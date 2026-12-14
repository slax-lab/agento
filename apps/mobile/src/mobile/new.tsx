import { useEffect, useMemo, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { Stack, router } from 'expo-router';
import { Picker, Section, Text, TextField, Toggle, useNativeState } from '@expo/ui/swift-ui';
import { lineLimit, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import type { DeviceOptions } from '@agento/core/agent';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { agentName, deviceName, projectName } from './presentation';
import { deviceActions } from './session-actions';
import { Group, Row, Sheet } from './ui/form';
import { Empty } from './ui/empty';
import { success, warning } from './ui/haptics';

// New conversation: choose an online Agent, a project on that device and an optional first message.
export default function NewConversation() {
  const { request, drafts } = useRelay();
  const devices = useRelayState(s => s.snapshot.devices), sessions = useRelayState(s => s.snapshot.sessions), workspace = useRelayState(s => s.workspace), online = useRelayState(s => s.connected && s.online);
  const ready = useMemo(() => devices.filter(d => d.status === 'online' && d.access === 'ready'), [devices]);
  const [deviceId, setDeviceId] = useState(''), [cwd, setCwd] = useState(''), [model, setModel] = useState(''), [dispatch, setDispatch] = useState(false), [busy, setBusy] = useState(false), [options, setOptions] = useState<DeviceOptions | null>(null);
  const device = ready.find(d => d.id === deviceId) || ready[0];
  const projects = useMemo(() => {
    if (!device) return [];
    const saved = workspace.workspaces.filter(w => w.deviceId === device.id).map(w => w.path);
    const recent = sessions.filter(s => s.deviceId === device.id && s.cwd).map(s => s.cwd);
    return [...new Set([...saved, ...recent])].slice(0, 30);
  }, [device, sessions, workspace.workspaces]);
  const path = cwd || projects[0] || '';
  const prompt = useNativeState(''), [text, setText] = useState('');
  // Options belong to one device; switching resets the model and dispatch choice during render.
  const [optionsFor, setOptionsFor] = useState('');
  if (device && optionsFor !== device.id) { setOptionsFor(device.id); setOptions(null); setModel(''); setDispatch(false); }
  useEffect(() => { if (!device || !online) return; let live = true; void deviceActions(request, device.id).then(v => { if (live) setOptions(v); }, () => {}); return () => { live = false; }; }, [device?.id, online]); // eslint-disable-line react-hooks/exhaustive-deps
  const defaultModel = options?.defaults?.model;
  const defaultName = options?.models.find(m => defaultModel ? m.id === defaultModel : m.isDefault)?.name || defaultModel;
  const create = async () => {
    if (!device || !path.startsWith('/') || busy) return;
    setBusy(true);
    try {
      const row = await request('create', { deviceId: device.id, cwd: path, model: model || undefined, dispatch: dispatch || undefined });
      if (text.trim()) drafts.set(v => ({ ...v, [row.id]: text }));
      success(); router.dismiss(); router.push({ pathname: '/chat/[key]', params: { key: row.id } });
    } catch (e) { warning(); Alert.alert('无法创建对话', errorMessage(e)); } finally { setBusy(false); }
  };
  const other = () => Platform.OS === 'ios' ? Alert.prompt('其他项目目录', `${deviceName(device?.name || '')} 上的绝对路径`, [{ text: '取消', style: 'cancel' }, { text: '使用', onPress: (v?: string) => { if (v?.trim().startsWith('/')) setCwd(v.trim()); else Alert.alert('请输入以 / 开头的绝对路径'); } }], 'plain-text', path) : undefined;
  const createWorkspace = () => Platform.OS === 'ios' && device && Alert.prompt('新建项目目录', '会在这台设备上创建目录并加入项目列表。', [{ text: '取消', style: 'cancel' }, { text: '创建', onPress: (v?: string) => { const p = v?.trim() || ''; if (!p.startsWith('/')) { Alert.alert('请输入以 / 开头的绝对路径'); return; } void request('createWorkspace', { deviceId: device.id, path: p }).then(() => { success(); setCwd(p); }, e => Alert.alert('无法创建目录', errorMessage(e))); } }], 'plain-text', path ? path.replace(/\/[^/]*$/, '/') : '/');
  const toolbar = <>
    <Stack.Screen options={{ title: '新对话' }} />
    <Stack.Toolbar placement="left"><Stack.Toolbar.Button accessibilityLabel="取消" onPress={() => router.back()}>取消</Stack.Toolbar.Button></Stack.Toolbar>
    <Stack.Toolbar placement="right"><Stack.Toolbar.Button variant="prominent" disabled={!device || !path.startsWith('/') || busy || !online} onPress={() => void create()}>{busy ? '正在创建' : '创建'}</Stack.Toolbar.Button></Stack.Toolbar>
  </>;
  if (!ready.length) return <>{toolbar}<Empty icon="devices" title={online ? '没有在线的 Agent' : '等待 Mac 连接'} detail="Agent 由 Mac 客户端接入。请在 Mac 上确认设备在线并已配对。" /></>;
  return <>{toolbar}<Sheet>
    <Group title="Agent">
      <Picker label="在哪里运行" selection={device?.id} onSelectionChange={v => { setDeviceId(String(v)); setCwd(''); }} modifiers={[pickerStyle('menu')]}>
        {ready.map(d => <Text key={d.id} modifiers={[tag(d.id)]}>{`${agentName(d.provider)} · ${deviceName(d.name)}`}</Text>)}
      </Picker>
      {!!options?.models.length && <Picker label="模型" selection={model} onSelectionChange={v => setModel(String(v))} modifiers={[pickerStyle('menu')]}>
        {[<Text key="" modifiers={[tag('')]}>{defaultName ? defaultName + '（默认）' : '默认'}</Text>, ...options.models.map(m => <Text key={m.id} modifiers={[tag(m.id)]}>{m.name}</Text>)]}
      </Picker>}
      {options?.dispatch && <Toggle label="作为主 Agent 调度其他设备" isOn={dispatch} onIsOnChange={setDispatch} />}
    </Group>
    <Group title="项目" footer={path ? path : '选择 Agent 在哪个目录中工作。'}>
      {projects.length ? <Picker label="工作目录" selection={path} onSelectionChange={v => setCwd(String(v))} modifiers={[pickerStyle('menu')]}>
        {[...new Set(cwd && !projects.includes(cwd) ? [cwd, ...projects] : projects)].map(p => <Text key={p} modifiers={[tag(p)]}>{projectName(p)}</Text>)}
      </Picker> : <Row title="还没有已知项目" detail="输入设备上的绝对路径" />}
      {Platform.OS === 'ios' && <Row title="其他目录…" icon="folder" onPress={other} />}
      {options?.workspace && Platform.OS === 'ios' && <Row title="新建项目目录…" icon="folder.badge.plus" onPress={() => createWorkspace()} />}
    </Group>
    <Section title="第一条消息" footer={<Text>创建后会放进输入框，由你确认发送。</Text>}>
      <TextField placeholder="描述你的任务（可选）" text={prompt} onTextChange={setText} axis="vertical" modifiers={[lineLimit({ min: 3, max: 8 })]} />
    </Section>
  </Sheet></>;
}

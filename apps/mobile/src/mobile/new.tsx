import { sourceAgent, projectOptions } from '@agento/core/agent-profiles';
import {workspaceRoots} from '@agento/core/project-folders';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DeviceOptions } from '@agento/core/agent';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { agentName, hostLabels, hostKey, projectName } from './presentation';
import { deviceActions } from './session-actions';
import { ChoiceSheet, type Choice } from './ui/choice';
import { composerModel, effortName } from './ui/composer-menu-types';
import { success, warning } from './ui/haptics';
import { color } from './theme';
import { Icon } from './icon';
import { repositoryPath } from '@agento/core/repositories';
import { canCreate, modelRows, projectOptional, validPath } from './workflow';

type Menu = { title: string; rows: Choice[]; selected: string; onSelect(id: string): void };
const field = { backgroundColor: color.surface, color: color.label, fontSize: 16, padding: 14, borderRadius: 15 };
const hint = { color: color.secondary, fontSize: 13, lineHeight: 18, paddingHorizontal: 6 };

function Select({ label, value, onPress }: { label: string; value: string; onPress(): void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, flexDirection: 'row', alignItems: 'center', padding: 15, gap: 12 })}>
    <Text style={{ color: color.label, fontSize: 16 }}>{label}</Text>
    <Text numberOfLines={1} style={{ flex: 1, textAlign: 'right', fontSize: 15, color: color.secondary }}>{value}</Text>
    <Icon name="down" size={13} />
  </Pressable>;
}

export default function NewConversation() {
  const { request, drafts, select } = useRelay();
  const insets = useSafeAreaInsets();
  const devices = useRelayState(s => s.snapshot.devices), sessions = useRelayState(s => s.snapshot.sessions);
  const features = useRelayState(s => s.workspace.features);
  const [directory, setDirectory] = useState<{ path?: string; extra?: boolean }>();
  const [extra,setExtra]=useState<string[]>([]);
  const [name,setName]=useState('');
  const [adding,setAdding]=useState(false);
  const [typed,setTyped]=useState('');
  const [listing, setListing] = useState<{ path: string; folders: string[]; truncated: boolean }>();
  const [browseError, setBrowseError] = useState('');
  const saved = useRelayState(s => s.workspace.workspaces), online = useRelayState(s => s.connected && s.online);
  const repositoryLaunch = features.includes('repositoryLaunch');
  const ready = useMemo(() => devices.filter(d=>canCreate(d,repositoryLaunch)), [devices,repositoryLaunch]);
  const { scope } = useLocalSearchParams<{ scope?: string }>();
  const labels = useMemo(() => hostLabels(devices), [devices]);
  const detail = (d: typeof devices[number]) => (labels.get(hostKey(d)) || d.name) +
    (devices.some(o => o.id !== d.id && sourceAgent(o) === sourceAgent(d) && hostKey(o) === hostKey(d)) ? ' · ' + d.remoteId.slice(-6) : '');
  const [id, setId] = useState(() => {
    if (!scope || scope === 'all') return ready[0]?.id || '';
    const scoped = ready.filter(d => d.id === scope || hostKey(d) === scope || d.provider === scope);
    return scoped.length === 1 ? scoped[0].id : '';
  });
  const device = ready.find(d => d.id === id);
  const [cwd, setCwd] = useState(''), [manual, setManual] = useState(false);
  const [model, setModel] = useState(''), [effort, setEffort] = useState(''), [permission, setPermission] = useState('');
  const [options, setOptions] = useState<DeviceOptions>(), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [dispatch, setDispatch] = useState(false), [text, setText] = useState(''), [menu, setMenu] = useState<Menu>();
  const [busy, setBusy] = useState(false), pending = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const repositories = device?.provider === 'cursor';
  const [repos,setRepos] = useState<string[]>([]);
  const [repoHint,setRepoHint] = useState<string>();
  useEffect(()=>{
    if (!repositories || !online) return;
    let active = true;
    void request('cloudProjects',{deviceId:id}).then(paths=>{
      if(active){setRepos(paths);setRepoHint('');}
    },()=>{if(active)setRepoHint('无法获取列表，请输入 owner/repo');});
    return ()=>{active=false};
  },[repositories,id,online,request]);
  const projects = useMemo(() => [...new Set([...saved.filter(w => w.deviceId === id).map(w => w.path),
    ...sessions.filter(s => s.deviceId === id).map(s => s.cwd),...repos].filter(p=>validPath(p)&&(!repositories||!!repositoryPath(p))))], [saved, sessions, id,repositories,repos]);
  // Pin the first suggestion. A live list resort must never change the destination.
  const suggested = projects[0];
  if (!repositories && suggested && !manual && !cwd) setCwd(suggested);
  const implicit = projectOptional(device?.provider || '');
  const path = implicit ? '/' : repositories ? repositoryPath(cwd) : cwd.trim();
  const available = !!device && online;
  useEffect(() => {
    if (!available) return;
    let live = true;
    void deviceActions(request, id, retry > 0).then(v => {
      if (live) { setOptions(v); setError(''); }
    }, e => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [id, available, request, retry]);
  useEffect(() => {
    if (!directory) return;
    let live = true;

    void request('projectFolders', { deviceId: id, path: directory.path }).then(
      result => { if (live) setListing(result); },
      e => { if (live) setBrowseError(errorMessage(e)); });
    return () => { live = false; };
  }, [request, id, directory]);
  const project = projectOptions(device||{},options);
  const multi = available && !!options && features.includes('projectSets') && project.multi;
  const browse = device && features.includes('projectFolders') && project.browse &&
    (['kimi','codex'].includes(device.provider)||features.includes('projectSets')) && device.remoteId !== 'localhost';
  const addPath=(value:string)=>{
    try{
      const dirs=workspaceRoots(path,[...extra,repositories ? repositoryPath(value):value.trim()]).slice(1);
      setExtra(dirs);setTyped('');setAdding(false);
    }catch(e){ Alert.alert('无法添加项目',errorMessage(e)); }
  };
  const addProject=()=>setMenu({
    title:'添加项目',selected:'',rows:[{id:'',label:browse?'浏览远程目录':'输入项目路径'},
      ...projects.filter(p=>p!==path&&!extra.includes(p)).map(p=>({id:p,label:projectName(p),detail:p}))],
    onSelect:value=>{
      if(value)return addPath(value);
      if(!browse)return setAdding(true);
      setBrowseError('');setListing(undefined);setDirectory({extra:true});
    }
  });
  const browseRoot = () => { setBrowseError(''); setListing(undefined); setDirectory({}); };
  const chooseDevice = (next: string) => {
    if (next === id) return;
    setDirectory(undefined);setExtra([]);setAdding(false);setName('');setTyped('');
    setRepos([]);setRepoHint(undefined);setId(next); setCwd(''); setManual(false); setOptions(undefined); setRetry(0); setError('');
    setModel(''); setEffort(''); setPermission(''); setDispatch(false);
  };
  const models = options?.models || [], permissions = options?.permissions || [];
  const defaultLabel = composerModel(models, options?.defaults || {}).title;
  const active = composerModel(models, options?.defaults || {}, { model: model || undefined, effort: effort || undefined });
  const allowed = available && (!repositories||!!text.trim()) && validPath(path) && !busy && !(path==='/' && (extra.length||name.trim())) && !adding && !extra.includes(path) &&
    (!extra.length || multi) && (!name.trim() || (multi && project.named));
  const target = devices.find(d => d.id === id);
  const selectedName = target ? agentName(sourceAgent(target)) + ' · ' + detail(target) : '';
  const create = async (folder = false) => {
    if (!allowed || pending.current) return;
    pending.current = true; setBusy(true);
    try {
      if (folder) {
        await request('createWorkspace', { deviceId: id, path });
        success(); setManual(false); return;
      }
      const row = await request('create', { deviceId: id, cwd: path, ...(repositories && {prompt:text}),
        ...(extra.length&&{additionalDirs:extra}), ...(name.trim()&&{workspaceName:name.trim()}),model: model || undefined, permission: features.includes('createPermission') ? permission || undefined : undefined, dispatch: dispatch || undefined });
      if (!row?.id) throw Error('没有收到新对话 ID，请先刷新列表');
      drafts.configure(row.id, { model: model || undefined, effort: effort || undefined, permission: permission || undefined });
      if (!repositories && text.trim()) drafts.set(v => ({ ...v, [row.id]: text }));
      if (!mounted.current) return;
      void select(row.id).catch(() => {});
      success(); router.replace({ pathname: '/chat/[key]', params: { key: row.id } });
    } catch (e) { warning(); Alert.alert(folder ? '无法创建目录' : '无法创建对话', errorMessage(e)); }
    finally { pending.current = false; setBusy(false); }
  };
  const selectRow = (title: string, rows: Choice[], selected: string, onSelect: (v: string) => void, fallback = '默认') =>
    <Select label={title} value={rows.find(r => r.id === selected)?.label || fallback} onPress={() => setMenu({ title, rows, selected, onSelect })} />;
  const label = selectedName || (id ? '设备离线，重新选择' : '选择在线设备');
  const card = { backgroundColor: color.surface, borderRadius: 16 };
  return <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <Stack.Screen options={{ title: '新对话', gestureEnabled: !busy,
      headerLeft: () => <Pressable disabled={busy} hitSlop={10} onPress={() => router.back()}><Text style={{ color: color.tint, fontSize: 16 }}>取消</Text></Pressable>,
      headerRight: () => <Pressable accessibilityRole="button" disabled={!allowed} hitSlop={8} onPress={() => void create()}><Text style={{ color: allowed ? color.tint : color.tertiary, fontWeight: '600', fontSize: 16 }}>{busy ? '请稍候' : repositories ? '创建并发送' : '创建'}</Text></Pressable> }} />
    <ScrollView keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, paddingBottom: 20 + insets.bottom }}>
      <View pointerEvents={busy ? 'none' : 'auto'} style={{ gap: 10, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
        <View style={card}>
          <Select label="Agent" value={label} onPress={() => setMenu({ title: '选择 Agent', selected: id, rows: ready.map(d => ({ id: d.id, label: agentName(sourceAgent(d)), detail: detail(d) })), onSelect: chooseDevice })} />
          {device && !implicit && <Select label={repositories?'仓库':'项目'} value={manual || !projects.length ? (repositories?'输入仓库':'自定义目录') : repositories ? (path.slice(1) || '选择仓库') : projectName(path)} onPress={() => setMenu({
            title: repositories?'GitHub 仓库':'项目', selected: manual ? '' : path, rows: [{ id: '', label: repositories?'输入 owner/repo':'自定义目录' }, ...projects.map(p => ({ id: p, label: projectName(p), detail: p }))],
            onSelect: value => { if (!value && browse) { browseRoot(); return; } setManual(!value); setCwd(value); },
          })} />}
        </View>
        {repositories && repoHint!=='' && <Text style={hint}>{repoHint ?? '读取仓库中，也可以输入 owner/repo'}</Text>}
        {!available && <Text style={hint}>{!online ? '等待 Mac 连接，可先写草稿。' : !id && ready.length ? '请选择在线设备。' : ready.length ? '请重新选择在线设备，或等待原设备上线。' : '暂时没有能新建对话的设备。'}</Text>}
        {!repositoryLaunch && devices.some(d => d.provider === 'cursor') && <Text style={hint}>Cursor 需要在桌面端选择仓库并发送首条消息，已有对话可在手机继续。</Text>}
        {device && !implicit && (manual || !projects.length ? <>
          {browse && <Select label="浏览远程目录" value={detail(device)} onPress={browseRoot} />}
          <TextInput style={field} accessibilityLabel="项目路径" value={cwd} onChangeText={v => { setManual(true); setCwd(v); }} autoCapitalize="none" autoCorrect={false} placeholder={repositories?'owner/repo 或 GitHub 链接':'设备上的绝对路径，以 / 开头'} placeholderTextColor={color.secondary} />
          {options?.workspace && validPath(path) && !projects.includes(path) && <Text style={{ ...hint, color: color.tint }} onPress={() => Alert.alert('新建项目目录', path, [{ text: '取消' }, { text: '创建目录', onPress: () => void create(true) }])}>在设备上新建此目录</Text>}
        </> : <Text style={hint}>{path}</Text>)}
        {multi && ((validPath(path) && path!=='/') || extra.length>0 || !!name || adding) && <View style={card}>
          {extra.map(p=><View key={p} style={{flexDirection:'row',alignItems:'center',paddingLeft:14}}>
            <View style={{flex:1,gap:3}}><Text numberOfLines={1} style={{color:color.label,fontSize:15}}>{projectName(p)}</Text>
              <Text numberOfLines={1} ellipsizeMode="middle" style={{color:color.secondary,fontSize:12}}>{p}</Text></View>
            <Pressable accessibilityRole="button" accessibilityLabel={'移除 '+p} style={{padding:16}} onPress={()=>setExtra(extra.filter(v=>v!==p))}><Text style={{color:color.tint}}>移除</Text></Pressable>
          </View>)}
          {adding ? <View style={{padding:10}}>
            <TextInput accessibilityLabel="附加项目路径" style={field} autoCapitalize="none" autoCorrect={false} value={typed} onChangeText={setTyped} placeholder={repositories?'owner/repo 或 GitHub 链接':'输入项目绝对路径'} placeholderTextColor={color.secondary}/>
            <View style={{flexDirection:'row',justifyContent:'flex-end',gap:24,padding:10}}>
              <Text style={{color:color.secondary}} onPress={()=>{setAdding(false);setTyped('');}}>取消</Text>
              <Text style={{color:color.tint}} onPress={()=>addPath(typed)}>添加</Text>
            </View>
          </View> : <Select label="添加项目" value={extra.length?'共 '+(extra.length+1)+' 个目录':'多目录工作区'} onPress={addProject}/>}
          {project.named && <TextInput style={field} maxLength={100} accessibilityLabel="工作区名称" value={name} onChangeText={setName} placeholder="工作区名称（可选）" placeholderTextColor={color.secondary}/>}
        </View>}
        {extra.includes(path)&&<Text style={hint}>主目录已在附加项目中，请先移除重复的目录。</Text>}
        {available && (!options || error) && <Text style={hint} onPress={error ? () => { setError(''); setRetry(n => n + 1); } : undefined}>{error ? error + ' · 点按重试' : '正在获取模型与权限…'}</Text>}
        {available && options && <>
          <View style={card}>
            {!!models.length && selectRow('模型', [{ id: '', label: defaultLabel ? defaultLabel + '（默认）' : '设备默认' }, ...modelRows(models)], model, v => { setModel(v); setEffort(''); })}
            {active.efforts.length > 1 && selectRow('思考强度', active.efforts.map(e => ({ id: e, label: effortName(e) })), active.effort || '', setEffort)}
            {!!permissions.length && selectRow('权限', [{ id: '', label: '使用会话默认' }, ...permissions.map(p => ({ id: p.id, label: p.name, detail: p.detail }))], permission, setPermission)}
            {options.dispatch && <View style={{ flexDirection: 'row', padding: 14, alignItems: 'center' }}><Text style={{ flex: 1, color: color.label, fontSize: 16 }}>允许调度其他设备</Text><Switch value={dispatch} onValueChange={setDispatch} /></View>}
          </View>
          {!models.length && !error && <Text style={hint} onPress={() => { setOptions(undefined); setRetry(n => n + 1); }}>{options.note || '设备未返回可选模型，将使用默认模型'} · 点按刷新</Text>}
          {!!(effort || permission) && <Text style={hint}>{features.includes('createPermission') ? '创建时提交权限，思考强度随首条消息发送。' : '所选强度和权限随首条消息提交，发送前可修改。'}</Text>}
        </>}
        <TextInput multiline value={text} accessibilityLabel="首条消息草稿" onChangeText={setText} placeholder={repositories?'输入首条任务（必填）':'描述任务（可选）'} placeholderTextColor={color.secondary} style={{ ...field, minHeight: 108, maxHeight: 192, textAlignVertical: 'top' }} />
        <Text style={hint}>{repositories?'Cursor 在收到任务时创建对话，点击「创建并发送」后开始执行。':'创建后保留为草稿，由你确认发送。'}</Text>
      </View>
    </ScrollView>
    {directory && <ChoiceSheet key={directory.path || 'home'} title="远程项目目录" rows={[
      ...(listing ? [{ id: 'use', label: '选择此目录', detail: listing.path },
        ...(listing.path !== '/' ? [{ id: 'up', label: '上级目录' }] : [])] :
        [{ id: 'retry', label: browseError ? '重试' : '正在读取目录…', detail: browseError }]),
      { id: 'type', label: '手动输入路径', detail: listing?.truncated ? '部分目录未列出，可直接输入路径' : undefined },
      ...(listing?.folders || []).map(name => ({ id: '/' + name, label: name, group: '子目录' })),
    ]} close={() => setDirectory(undefined)} onSelect={value => {
      if (directory.extra && value==='use' && listing) return addPath(listing.path);
      if (directory.extra && value==='type') {setAdding(true);return;}
      if (value === 'type' || value === 'use') { setManual(true); setCwd(listing?.path || ''); return; }
      setListing(undefined);
      if (!listing) { setBrowseError(''); setDirectory({ ...directory }); return; }
      setDirectory({ extra:directory.extra,path: value === 'up' ? listing.path.slice(0, listing.path.lastIndexOf('/')) || '/' : listing.path.replace(/\/$/, '') + value });
    }} />}
    {menu && <ChoiceSheet {...menu} close={() => setMenu(undefined)} />}
  </KeyboardAvoidingView>;
}

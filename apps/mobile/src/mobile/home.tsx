import { sourceAgent } from '@agento/core/agent-profiles';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { Stack, router, useIsFocused } from 'expo-router';
import { SessionList } from './ui/session-list';
import { ChoiceSheet, type Choice } from './ui/choice';
import { Icon } from './icon';
import { canCreate } from './workflow';
import type { SessionAction } from '@agento/core/agent';
import type { HubSession } from '@agento/core/hub';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { deviceOnline } from '@agento/core/presence';
import { agentName, hostKey, hostLabels, inScope, displayGroups, createSectionView, matchesFocus, type FocusFilter, type ListGrouping } from './presentation';
import { useCollapsedGroups, useListPreferences } from './preferences';
import { deviceActions, runSessionAction } from './session-actions';
import { Empty } from './ui/empty';
import { SessionRow } from './ui/session-row';
import type { RowAction } from './ui/session-row-types';
import { color } from './theme';
import { Welcome } from './welcome';

const grouping: { id: ListGrouping; title: string; icon: 'clock' | 'devices' | 'folder' | 'person.2' }[] = [{ id: 'recent', title: '按时间', icon: 'clock' }, { id: 'agent', title: '按 Agent', icon: 'person.2' }, { id: 'device', title: '按设备', icon: 'devices' }, { id: 'project', title: '按项目', icon: 'folder' }];
const filters: { id: FocusFilter; label: string }[] = [
  { id: 'attention', label: '待处理' }, { id: 'running', label: '进行中' }, { id: 'unread', label: '未读' }, { id: 'failed', label: '失败' },
];
const noActions: readonly SessionAction[] = [];

export default function Home() {
  const { ready, credentials } = useRelay();
  if (!ready) return <><Stack.Screen options={{ title: '对话' }} /><Empty busy title="正在读取配对" /></>;
  if (!credentials) return <Welcome />;
  return <Conversations key={credentials.hostId} hostId={credentials.hostId} hostName={credentials.hostName} />;
}

function Conversations({ hostId, hostName }: { hostId: string; hostName: string }) {
  const { request, select } = useRelay();
  const listReady = useRelayState(s => s.listReady);
  // Ignore list churn behind the pushed chat. The store keeps syncing, and
  // the first focused render reads the latest snapshot.
  const focused = useIsFocused();
  const snapshot = useRelayState(s => s.snapshot, (a, b) => !focused || a === b), online = useRelayState(s => s.connected && s.online);
  const prefs = useListPreferences(hostId), [search, setSearch] = useState(''), [refreshing, setRefreshing] = useState(false);
  const { focus, unread } = prefs;
  const chosen = (id: FocusFilter) => id === 'unread' ? unread : focus === id;
  const toggle = (id: FocusFilter) => prefs.set(id === 'unread' ? { unread: !unread } : { focus: id === focus ? undefined : id });
  const [showScope, setShowScope] = useState(false);
  const [choices, setChoices] = useState<Choice[]>();
  const sidebar = useRelayState(s => s.sidebar);
  const hosts = useMemo(() => hostLabels(snapshot.devices), [snapshot.devices]);
  const counts = useMemo(() => {
    const index = new Map(snapshot.devices.map(d => [d.id, d]));
    const rows = snapshot.sessions.filter(s => inScope(s, prefs.scope, index));
    return filters.map(f => ({ ...f, count: rows.filter(s => matchesFocus(s, f.id)).length }));
  }, [snapshot.sessions, snapshot.devices, prefs.scope]);
  const [actions, setActions] = useState<Record<string, readonly SessionAction[]>>({});
  const devices = useMemo(() => new Map(snapshot.devices.map(d => [d.id, { name: hosts.get(hostKey(d)), offline: deviceOnline(d) === false }])), [snapshot.devices, hosts]);
  const project = useMemo(() => createSectionView(), []);
  const query = useDeferredValue(search);
  const [selection, setGroup] = useState(''), [showGroups, setShowGroups] = useState(false);
  const group = selection.startsWith('folder/') && sidebar && !sidebar.folders.some(f => 'folder/' + f.id === selection) ? '' : selection;
  const allSections = useMemo(() => project(snapshot, { sidebar, focus, scope: prefs.scope, running: false, unread, search: query }, prefs.grouping), [project, snapshot, sidebar, prefs.scope, focus, unread, prefs.grouping, query]);
  const sections = useMemo(() => group ? allSections.filter(s => s.id === group) : allSections, [allSections, group]);
  const groups = useMemo(() => [{ id: '', label: '所有分组' }, ...allSections.map(s => ({
    id: s.id, label: s.title, detail: (s.folder ? (s.folder.pinned ? '置顶文件夹 · ' : '文件夹 · ') : '') + s.data.length + ' 条对话',
  }))], [allSections]);
  const chooseGroup = (grouping: ListGrouping) => { setGroup(''); prefs.set({ grouping }); };
  const repositoryLaunch = useRelayState(s => s.workspace.features.includes('repositoryLaunch'));
  const ready = snapshot.devices.filter(d=>canCreate(d, repositoryLaunch)).length;
  const create = () => {
    // A named device/Agent scope must never silently create on a different machine.
    const target = group.startsWith('agent/') ? group.slice(6) : group.startsWith('host/') ? group : prefs.scope;
    const scope = snapshot.devices.some(d => d.id === target || hostKey(d) === target || d.provider === target) ? target : 'all';
    router.push({ pathname: '/new', params: { scope } });
  };
  const scopes = useMemo(() => [
    ...[...hosts].map(([id,title]) => ({ id, title: '设备 · ' + title })),
    ...snapshot.devices.map(d => ({ id: d.id, title: agentName(sourceAgent(d)) + ' · ' + hosts.get(hostKey(d)) +
      (snapshot.devices.some(o => o.id !== d.id && sourceAgent(o) === sourceAgent(d) && hostKey(o) === hostKey(d)) ? ' · ' + d.remoteId.slice(-6) : '') })),
  ], [snapshot.devices, hosts]);
  // Load each device's advertised actions once, in the background.
  const deviceIds = useMemo(() => [...new Set(snapshot.sessions.map(s => s.deviceId))].filter(id => snapshot.devices.some(d => d.id === id && d.status === 'online' && d.access === 'ready')), [snapshot.sessions, snapshot.devices]);
  useEffect(() => {
    if (!online || !focused || Platform.OS !== 'ios') return;
    let live = true;
    for (const id of deviceIds.filter(id => !actions[id]).slice(0, 4)) void deviceActions(request, id).then(v => {
      if (live) setActions(prev => prev[id] ? prev : { ...prev, [id]: v.actions });
    }, () => {});
    return () => { live = false; };
  }, [actions, deviceIds, online, request, focused]);
  const open = useCallback((s: HubSession) => {
    void select(s.id).catch(() => {});
    router.push({ pathname: '/chat/[key]', params: { key: s.id } });
  }, [select]);
  const act = useCallback((s: HubSession, action: RowAction) => runSessionAction(request, s, action, (title, e) => Alert.alert(title, errorMessage(e))), [request]);
  const refresh = useCallback(async () => { setRefreshing(true); try { await request('refresh'); await new Promise(r => setTimeout(r, 600)); } catch (e) { Alert.alert('无法刷新', errorMessage(e)); } finally { setRefreshing(false); } }, [request]);
  const loadingMore = useRef(false);
  const [paging, setPaging] = useState(false);
  const more = useCallback(() => {
    if (loadingMore.current || !snapshot.hasMore || !online) return;
    loadingMore.current = true; setPaging(true);
    void request('more').catch(e => Alert.alert('加载更多失败', errorMessage(e))).finally(() => { loadingMore.current = false; setPaging(false); });
  }, [snapshot.hasMore, online, request]);
  // Search can miss every row in the first page. Fetch a bounded number of older pages.
  const pages = useRef(0);
  useEffect(() => { pages.current = 0; }, [query, group, prefs.scope, focus, unread]);
  useEffect(() => {
    if (!focused || !online || !snapshot.hasMore || !query.trim() || paging || pages.current >= 3 || sections.some(s => s.data.length)) return;
    const timer = setTimeout(() => { pages.current++; more(); }, 450);
    return () => clearTimeout(timer);
  }, [focused, online, snapshot.hasMore, query, paging, sections, more]);
  const hideIcon = useMemo(() => new Set(prefs.grouping === 'agent'
    ? sections.filter(g => g.id.startsWith('agent/')).flatMap(g => g.data.map(s => s.id)) : []), [prefs.grouping, sections]);
  const { collapsed, toggleSection } = useCollapsedGroups(hostId, query.trim());
  const displaySections = useMemo(() => displayGroups(sections, collapsed), [sections, collapsed]);
  const lastGroup = displaySections.at(-1);
  const lastRow = lastGroup?.data.at(-1);
  const renderSession = useCallback((item: HubSession) => (
    <SessionRow session={item} hideIcon={hideIcon.has(item.id)} device={devices.get(item.deviceId)?.name || ''} offline={!!devices.get(item.deviceId)?.offline} actions={actions[item.deviceId] || noActions}
      open={open} act={act} onAppear={item === lastRow ? more : undefined} />
  ), [devices, actions, open, act, lastRow, more, hideIcon]);
  const title = prefs.scope === 'all' ? '对话' : scopes.find(s => s.id === prefs.scope)?.title || '对话';
  const heading = sections.find(s => s.id === group)?.title || filters.filter(f => chosen(f.id)).map(f => f.label).join(' · ') || title;
  const filtered = !!group || prefs.scope !== 'all' || !!focus || unread;
  const clear = () => { setGroup(''); prefs.set({ scope: 'all', focus: undefined, unread: false }); };
  const filterItems = counts.map(f => ({ id: 'focus/' + f.id, label: f.label + ' · ' + f.count, group: '筛选' }));
  const androidMenu = [
    { id: 'all', label: '全部对话' }, ...filterItems,
    ...grouping.map(g => ({ id: 'group/' + g.id, label: g.title, group: '分组' })),
    { id: 'scope', label: '设备与 Agent…', detail: title },
  ];
  const empty = sections.length ? <></> : !online ? <Empty icon="wifiSlash" title="等待 Mac 连接" detail={`${hostName} 恢复中转后，对话会自动同步。`} />
    : !listReady || snapshot.refreshing && !snapshot.sessions.length ? <Empty busy title="正在同步对话" />
    : search ? <Empty icon="magnify" title="没有找到对话" detail={`没有与“${search}”匹配的已加载对话。`} />
    : filtered ? <Empty icon="filter" title="没有符合筛选的对话" ><Text onPress={clear} style={{ padding: 12, color: color.tint }}>查看全部对话</Text></Empty>
    : <Empty icon="chat" title="还没有对话" detail={ready ? '轻点新建，开始和 Agent 对话。' : '在 Mac 客户端接入 Agent 后，对话会显示在这里。'} />;
  const header = Platform.OS !== 'ios' ? <>
    <Stack.Screen options={{ title: heading, headerTransparent: false, headerRight: () => <View style={{ flexDirection: 'row', gap: 22 }}>
      <Pressable accessibilityLabel="设置" onPress={() => router.push('/settings')} hitSlop={8}><Icon name="mode" /></Pressable>
      {(!!group || allSections.length > 1) && <Pressable accessibilityLabel="查找分组" onPress={() => setShowGroups(true)} hitSlop={8}><Icon name="folder" color={group ? color.tint : color.label} /></Pressable>}
      <Pressable accessibilityLabel="筛选与分组" onPress={() => setChoices(androidMenu)} hitSlop={8}><Icon name="filter" color={filtered ? color.tint : color.label} /></Pressable>
      <Pressable accessibilityLabel="新对话" disabled={!online || !ready} onPress={create} hitSlop={8}><Icon name="compose" color={online && ready ? color.tint : color.tertiary} /></Pressable>
    </View> }} />
    <TextInput value={search} onChangeText={setSearch} accessibilityLabel="搜索对话" placeholder="搜索对话、文件夹、项目、设备" placeholderTextColor={color.secondary} style={{ marginHorizontal: 16, borderRadius: 14, backgroundColor: color.fill, padding: 12, color: color.label }} />
    {choices && <ChoiceSheet title="筛选与分组" rows={choices} selected={[...counts.filter(f => chosen(f.id)).map(f => 'focus/' + f.id), 'group/' + prefs.grouping, ...(!filtered || prefs.scope !== 'all' ? [prefs.scope] : [])]} close={() => setChoices(undefined)} onSelect={id => {
      if (id === 'all') clear();
      else if (id.startsWith('group/')) chooseGroup(id.slice(6) as ListGrouping);
      else if (id.startsWith('focus/')) toggle(id.slice(6) as FocusFilter);
      else if (id === 'scope') setShowScope(true);
    }} />}
  </> : <>
    <Stack.Screen options={{ title: heading, headerLargeTitleEnabled: true }} />
    <Stack.SearchBar placeholder="搜索对话、文件夹、项目、设备" onChangeText={e => setSearch(e.nativeEvent.text)} onCancelButtonPress={() => setSearch('')} hideWhenScrolling={false} />
    <Stack.Toolbar placement="left">
      <Stack.Toolbar.Button icon="gearshape" accessibilityLabel="设置" onPress={() => router.push('/settings')} />
    </Stack.Toolbar>
    <Stack.Toolbar placement="right">
      {(!!group || allSections.length > 1) && <Stack.Toolbar.Button icon={group ? 'folder.fill' : 'folder'} accessibilityLabel="查找分组" onPress={() => setShowGroups(true)} />}
      <Stack.Toolbar.Menu icon={filtered ? 'line.3.horizontal.decrease.circle.fill' : 'line.3.horizontal.decrease.circle'} accessibilityLabel="筛选与分组">
        <Stack.Toolbar.Menu inline title="显示">
          <Stack.Toolbar.MenuAction icon="tray.full" isOn={!filtered} onPress={clear}>全部对话</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="desktopcomputer" isOn={prefs.scope !== 'all'} onPress={() => setShowScope(true)}>设备与 Agent…</Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu inline title="筛选">
          {counts.map(f => <Stack.Toolbar.MenuAction key={f.id} isOn={chosen(f.id)} onPress={() => toggle(f.id)}>{f.label + ' · ' + f.count}</Stack.Toolbar.MenuAction>)}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu inline title="分组">
          {grouping.map(g => <Stack.Toolbar.MenuAction key={g.id} isOn={prefs.grouping === g.id} onPress={() => chooseGroup(g.id)}>{g.title}</Stack.Toolbar.MenuAction>)}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
    <Stack.Toolbar placement="bottom">
      <Stack.Toolbar.SearchBarSlot />
      <Stack.Toolbar.Spacer />
      <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel="新对话" disabled={!online || !ready} onPress={create} />
    </Stack.Toolbar>
  </>;
  return <>{header}
    {showScope && <ChoiceSheet title="设备与 Agent" selected={prefs.scope} close={() => setShowScope(false)}
      rows={[{ id: 'all', label: '全部设备' }, ...scopes.map(s => ({
        id: s.id, label: s.title.replace(/^设备 · /, ''), group: s.id.startsWith('host/') ? '设备' : 'Agent',
      }))]} onSelect={scope => { setGroup(''); prefs.set({ scope }); }} />}
    {showGroups && <ChoiceSheet title="分组" rows={groups} selected={group} close={() => setShowGroups(false)} onSelect={id => { if (collapsed.has(id)) toggleSection(id); setGroup(id); }} />}
    <SessionList sections={displaySections} toggleSection={toggleSection} refresh={refresh} renderSession={renderSession}
      refreshing={refreshing} more={more} empty={empty} />
    {online && snapshot.hasMore && (!!search || filtered || !lastRow) && <Pressable disabled={paging} onPress={more}
      style={{ alignItems: 'center', padding: 12, backgroundColor: color.background }}>
      <Text style={{ color: color.tint }}>{paging ? '正在查找更早对话…' : '加载更早的对话'}</Text>
    </Pressable>}
  </>;
}

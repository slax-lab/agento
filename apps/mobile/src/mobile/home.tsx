import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, RefreshControl, SectionList, Text, View } from 'react-native';
import { Stack, router, useIsFocused } from 'expo-router';
import { Host, List, Section, Text as NativeText } from '@expo/ui/swift-ui';
import { font, foregroundStyle, listStyle, refreshable } from '@expo/ui/swift-ui/modifiers';
import type { SessionAction } from '@agento/core/agent';
import type { HubSession } from '@agento/core/hub';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { deviceOnline } from '@agento/core/presence';
import { agentName, deviceName, createSectionView, type SessionSection, type ListGrouping } from './presentation';
import { useListPreferences } from './preferences';
import { deviceActions, runSessionAction } from './session-actions';
import { ConnectionBanner } from './ui/status';
import { Empty } from './ui/empty';
import { SessionRow } from './ui/session-row';
import type { RowAction } from './ui/session-row-types';
import { color } from './theme';
import { Welcome } from './welcome';

const grouping: { id: ListGrouping; title: string; icon: 'clock' | 'devices' | 'folder' | 'person.2' }[] = [{ id: 'recent', title: '按时间', icon: 'clock' }, { id: 'agent', title: '按 Agent', icon: 'person.2' }, { id: 'device', title: '按设备', icon: 'devices' }, { id: 'project', title: '按项目', icon: 'folder' }];
const noActions: readonly SessionAction[] = [];

export default function Home() {
  const { ready, credentials } = useRelay();
  if (!ready) return <><Stack.Screen options={{ title: '对话' }} /><Empty busy title="正在读取配对" /></>;
  if (!credentials) return <Welcome />;
  return <Conversations hostId={credentials.hostId} hostName={credentials.hostName} />;
}

function Conversations({ hostId, hostName }: { hostId: string; hostName: string }) {
  const { request, select } = useRelay();
  const listReady = useRelayState(s => s.listReady);
  // Ignore list churn behind the pushed chat. The store keeps syncing, and
  // the first focused render reads the latest snapshot.
  const focused = useIsFocused();
  const snapshot = useRelayState(s => s.snapshot, (a, b) => !focused || a === b), online = useRelayState(s => s.connected && s.online);
  const prefs = useListPreferences(hostId), [search, setSearch] = useState(''), [refreshing, setRefreshing] = useState(false);
  const [actions, setActions] = useState<Record<string, readonly SessionAction[]>>({});
  const devices = useMemo(() => new Map(snapshot.devices.map(d => [d.id, { name: deviceName(d.name), offline: deviceOnline(d) === false }])), [snapshot.devices]);
  const project = useMemo(() => createSectionView(), []);
  const query = useDeferredValue(search);
  const sections = useMemo(() => project(snapshot, { scope: prefs.scope, running: prefs.running, unread: prefs.unread, search: query }, prefs.grouping), [project, snapshot, prefs.scope, prefs.running, prefs.unread, prefs.grouping, query]);
  const ready = snapshot.devices.filter(d => d.access === 'ready' && d.status === 'online').length;
  const scopes = useMemo((): { id: string; title: string }[] => [...new Set(snapshot.devices.map(d => d.provider as string))].map(id => ({ id, title: agentName(id) })).concat(snapshot.devices.map(d => ({ id: d.id, title: deviceName(d.name) }))), [snapshot.devices]);
  // Load each device's advertised actions once, in the background.
  const deviceIds = useMemo(() => [...new Set(snapshot.sessions.map(s => s.deviceId))].filter(id => snapshot.devices.some(d => d.id === id && d.status === 'online' && d.access === 'ready')), [snapshot.sessions, snapshot.devices]);
  useEffect(() => {
    if (!online) return;
    let live = true;
    for (const id of deviceIds) if (!actions[id]) void deviceActions(request, id).then(v => {
      if (live) setActions(prev => prev[id] ? prev : { ...prev, [id]: v.actions });
    }, () => {});
    return () => { live = false; };
  }, [actions, deviceIds, online, request]);
  const open = useCallback((s: HubSession) => {
    void select(s.id).catch(() => {});
    router.push({ pathname: '/chat/[key]', params: { key: s.id } });
  }, [select]);
  const act = useCallback((s: HubSession, action: RowAction) => runSessionAction(request, s, action, (title, e) => Alert.alert(title, errorMessage(e))), [request]);
  const refresh = useCallback(async () => { setRefreshing(true); try { await request('refresh'); await new Promise(r => setTimeout(r, 600)); } catch (e) { Alert.alert('无法刷新', errorMessage(e)); } finally { setRefreshing(false); } }, [request]);
  const loadingMore = useRef(false);
  const more = useCallback(() => {
    if (loadingMore.current || !snapshot.hasMore || !online) return;
    loadingMore.current = true;
    void request('more').catch(() => {}).finally(() => { loadingMore.current = false; });
  }, [snapshot.hasMore, online, request]);
  const renderSession = useCallback((item: HubSession) => (
    <SessionRow session={item} device={devices.get(item.deviceId)?.name || ''} offline={prefs.grouping !== 'agent' && !!devices.get(item.deviceId)?.offline} actions={actions[item.deviceId] || noActions}
      open={open} act={act} onAppear={item === sections.at(-1)?.data.at(-1) ? more : undefined} />
  ), [devices, actions, open, act, sections, more, prefs.grouping]);
  const title = prefs.scope === 'all' ? '对话' : scopes.find(s => s.id === prefs.scope)?.title || '对话';
  const filtered = prefs.scope !== 'all' || prefs.running || prefs.unread;
  const empty = !online ? <Empty icon="wifiSlash" title="等待 Mac 连接" detail={`${hostName} 恢复中转后，对话会自动同步。`} />
    : !listReady || snapshot.refreshing && !snapshot.sessions.length ? <Empty busy title="正在同步对话" />
    : search ? <Empty icon="magnify" title="没有找到对话" detail={`没有与“${search}”匹配的已加载对话。`} />
    : filtered ? <Empty icon="filter" title="没有符合筛选的对话" detail="调整筛选条件，或查看全部对话。" />
    : <Empty icon="chat" title="还没有对话" detail={ready ? '轻点新建，开始和 Agent 对话。' : '在 Mac 客户端接入 Agent 后，对话会显示在这里。'} />;
  const header = <>
    <Stack.Screen options={{ title, headerLargeTitleEnabled: true }} />
    <Stack.SearchBar placeholder="搜索对话、项目、设备" onChangeText={e => setSearch(e.nativeEvent.text)} onCancelButtonPress={() => setSearch('')} hideWhenScrolling={false} />
    <Stack.Toolbar placement="left">
      <Stack.Toolbar.Button icon="gearshape" accessibilityLabel="设置" onPress={() => router.push('/settings')} />
    </Stack.Toolbar>
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Menu icon={filtered ? 'line.3.horizontal.decrease.circle.fill' : 'line.3.horizontal.decrease.circle'} accessibilityLabel="筛选与分组">
        <Stack.Toolbar.Menu inline title="显示">
          <Stack.Toolbar.MenuAction icon="tray.full" isOn={prefs.scope === 'all'} onPress={() => prefs.set({ scope: 'all' })}>全部对话</Stack.Toolbar.MenuAction>
          {scopes.map(s => <Stack.Toolbar.MenuAction key={s.id} isOn={prefs.scope === s.id} onPress={() => prefs.set({ scope: s.id })}>{s.title}</Stack.Toolbar.MenuAction>)}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu inline title="筛选">
          <Stack.Toolbar.MenuAction icon="bolt" isOn={prefs.running} onPress={() => prefs.set({ running: !prefs.running })}>仅进行中</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="circle.inset.filled" isOn={prefs.unread} onPress={() => prefs.set({ unread: !prefs.unread })}>仅未读</Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.Menu inline title="分组">
          {grouping.map(g => <Stack.Toolbar.MenuAction key={g.id} isOn={prefs.grouping === g.id} onPress={() => prefs.set({ grouping: g.id })}>{g.title}</Stack.Toolbar.MenuAction>)}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
    <Stack.Toolbar placement="bottom">
      <Stack.Toolbar.SearchBarSlot />
      <Stack.Toolbar.Spacer />
      <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel="新对话" disabled={!online || !ready} onPress={() => router.push('/new')} />
    </Stack.Toolbar>
  </>;
  if (Platform.OS === 'ios') {
    const total = sections.reduce((n, s) => n + s.data.length, 0);
    return <>{header}
      <View style={{ flex: 1 }}>
        <SessionList sections={sections} plain={prefs.grouping === 'recent'} refresh={refresh} renderSession={renderSession} />
        {!total && <View pointerEvents="box-none" style={{ position: 'absolute', inset: 0 }}>{empty}</View>}
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0 }}><ConnectionBanner /></View>
      </View>
    </>;
  }
  return <>{header}
    <SectionList sections={sections} keyExtractor={s => s.id} contentInsetAdjustmentBehavior="automatic" stickySectionHeadersEnabled
      renderSectionHeader={({ section }) => <Text style={{ paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6, fontSize: 13, fontWeight: '600', color: color.secondary, backgroundColor: color.background }}>{section.title}</Text>}
      renderItem={({ item }) => renderSession(item)}
      ListHeaderComponent={<ConnectionBanner />} ListEmptyComponent={empty} onEndReached={more} onEndReachedThreshold={0.5} contentContainerStyle={{ flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />} />
  </>;
}

// Each SwiftUI ForEach owns an independent pool, even for offscreen
// sections. Use a single pool when grouping by many projects or devices.
type Heading = { heading: string; id: string };
type ListItem = HubSession | Heading;
const listKey = (item: ListItem) => ('heading' in item ? 'h/' : 's/') + item.id;
const SessionList = memo(function SessionList({ sections, plain, refresh, renderSession }: {
  sections: SessionSection[]; plain: boolean; refresh(): Promise<void>; renderSession(item: HubSession): React.ReactElement;
}) {
  const pooled = useMemo(() => sections.length > 8
    ? sections.flatMap<ListItem>(s => [{ heading: s.title, id: s.id }, ...s.data])
    : null, [sections]);
  const render = useCallback(({ item }: { item: ListItem }) => 'heading' in item
    ? <NativeText modifiers={[font({ size: 15, weight: 'semibold' }), foregroundStyle({ type: 'hierarchical', style: 'secondary' })]}>{item.heading}</NativeText>
    : renderSession(item), [renderSession]);
  return <Host style={{ flex: 1 }}>
    <List modifiers={[listStyle(plain || pooled ? 'plain' : 'insetGrouped'), refreshable(refresh)]}>
      {pooled ? <List.ForEach data={pooled} keyExtractor={listKey} estimatedItemSize={72}>{render}</List.ForEach>
        : sections.map((section, index) => <Section key={section.id} title={section.title}>
          <List.ForEach data={section.data} keyExtractor={listKey} overscanCount={index ? 5 : 10} estimatedItemSize={78}>
            {render}
          </List.ForEach>
        </Section>)}
    </List>
  </Host>;
});

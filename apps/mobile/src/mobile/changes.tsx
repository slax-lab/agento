import {nativePatch} from './workflow';
import { useMemo, useEffect, useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRelay, useRelayState } from '../relay/context';
import { color, mono } from './theme';
import { Empty } from './ui/empty';

// Only an explicit workspace selection requests a provider diff.
export default function Changes() {
  const { key, turn = '', workspace } = useLocalSearchParams<{ key: string; turn?: string; workspace?: string }>();
  const { request } = useRelay();
  const [result, setResult] = useState<{ key: string; revision: number; diff?: string; error?: string }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (workspace !== '1') return;
    let active = true;
    void request('workspaceDiff', { key, refresh: true }).then(
      value => { if (active) setResult({ key, revision, diff: value?.diff || '' }); },
      error => { if (active) setResult({ key, revision, error: error.message }); },
    );
    return () => { active = false; };
  }, [workspace, key, revision, request]);
  const current = workspace === '1' && result?.key === key ? result : undefined;
  const loading = workspace === '1' && current?.revision !== revision;
  const diff = useRelayState(s => s.key === key ? s.conversation.diffs?.[turn] : undefined);
  const selected=useRelayState(s=>s.key===key?s.conversation.turns.find(t=>t.turn_id===turn):undefined);
  const raw = workspace === '1' ? current?.diff : diff || nativePatch(selected);
  const lines = useMemo(() => raw ? raw.split('\n') : [], [raw]);
  return <>
    <Stack.Screen options={{ title: '文件改动', headerLeft: () => <Pressable hitSlop={10} onPress={() => router.back()}><Text style={{ fontSize: 16, color: color.tint }}>完成</Text></Pressable> }} />
    <FlatList data={lines} refreshing={loading} onRefresh={workspace === '1' ? () => setRevision(v => v + 1) : undefined} keyExtractor={(_, i) => String(i)} contentInsetAdjustmentBehavior="automatic"
      ListEmptyComponent={<Empty title={loading ? '正在读取工作区…' : current?.error || '没有可显示的改动'} icon="code" />}
      contentContainerStyle={{ paddingVertical: 12, flexGrow: 1 }}
      renderItem={({ item }) => {
        const header = /^(diff --git |--- |\+\+\+ )/.test(item);
        const added = !header && item.startsWith('+'), deleted = !header && item.startsWith('-');
        return <View style={{ paddingHorizontal: 12, backgroundColor: header ? color.fill : added ? '#33bb661a' : deleted ? '#ff44441a' : undefined }}>
          <Text selectable style={{ fontFamily: mono, fontSize: 13, lineHeight: 20, color: item.startsWith('@@') ? color.tint : color.label, fontWeight: header ? '600' : '400' }}>{item}</Text>
        </View>;
      }} />
  </>;
}

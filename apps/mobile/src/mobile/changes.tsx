import {nativePatch} from './workflow';
import { useMemo } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRelayState } from '../relay/context';
import { color, mono } from './theme';
import { Empty } from './ui/empty';

// Only the native diff for the selected turn, never a fresh workspace scan.
export default function Changes() {
  const { key, turn } = useLocalSearchParams<{ key: string; turn: string }>();
  const diff = useRelayState(s => s.key === key ? s.conversation.diffs?.[turn] : undefined);
  const selected=useRelayState(s=>s.key===key?s.conversation.turns.find(t=>t.turn_id===turn):undefined);
  const lines = useMemo(() => (diff||nativePatch(selected))?.split('\n') || [], [diff,selected]);
  return <>
    <Stack.Screen options={{ title: '文件改动', headerLeft: () => <Pressable hitSlop={10} onPress={() => router.back()}><Text style={{ fontSize: 16, color: color.tint }}>完成</Text></Pressable> }} />
    <FlatList data={lines} keyExtractor={(_, i) => String(i)} contentInsetAdjustmentBehavior="automatic"
      ListEmptyComponent={<Empty title="没有可显示的改动" icon="code" />}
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

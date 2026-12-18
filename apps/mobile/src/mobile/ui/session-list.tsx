import { Pressable, RefreshControl, SectionList, Text } from 'react-native';
import { Icon } from '../icon';
import { color } from '../theme';
import { ConnectionBanner } from './status';
import type { Props } from './session-list-types';

export function SessionList({ sections, toggleSection, renderSession, empty, more, refreshing, refresh }: Props) {
  return (
    <SectionList sections={sections} keyExtractor={s => s.id} contentInsetAdjustmentBehavior="automatic" stickySectionHeadersEnabled
      renderSectionHeader={({ section: s }) => <Pressable onPress={() => toggleSection(s.id)} disabled={!s.count}
        accessibilityRole="button" accessibilityState={{ expanded: !s.collapsed, disabled: !s.count }}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46,
          paddingHorizontal: 16, backgroundColor: pressed ? color.grouped : color.background })}>
        {s.folder && <Icon name="folder" size={17} color={color.tint} />}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, fontWeight: '600', color: color.label }}>{s.title}</Text>
        {(s.folder?.pinned || s.id === 'pins') && <Icon name="pin" size={13} />}
        <Text style={{ marginLeft: 'auto', fontSize: 14, color: color.secondary }}>{s.count}</Text>
        {!!s.count && <Icon name={s.collapsed ? 'chevron' : 'down'} size={16} />}
      </Pressable>}
      renderItem={({ item }) => renderSession(item)}
      ListHeaderComponent={<ConnectionBanner />} ListEmptyComponent={empty} onEndReached={sections.at(-1)?.data.length ? more : undefined} onEndReachedThreshold={0.5} contentContainerStyle={{ flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />} />
  );
}

import { RefreshControl, SectionList, Text } from 'react-native';
import { color } from '../theme';
import { ConnectionBanner } from './status';
import type { Props } from './session-list-types';

export function SessionList({ sections, renderSession, empty, more, refreshing, refresh }: Props) {
  return (
    <SectionList sections={sections} keyExtractor={s => s.id} contentInsetAdjustmentBehavior="automatic" stickySectionHeadersEnabled
      renderSectionHeader={({ section }) => !section.title ? null : <Text style={{ paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6, fontSize: 13, fontWeight: '600', color: color.secondary, backgroundColor: color.background }}>{section.title}</Text>}
      renderItem={({ item }) => renderSession(item)}
      ListHeaderComponent={<ConnectionBanner />} ListEmptyComponent={empty} onEndReached={more} onEndReachedThreshold={0.5} contentContainerStyle={{ flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />} />
  );
}

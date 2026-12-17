import { memo, useCallback, useMemo } from 'react';
import { Host, List, Section, Text as NativeText } from '@expo/ui/swift-ui';
import { font, foregroundStyle, listStyle, refreshable } from '@expo/ui/swift-ui/modifiers';
import type { HubSession } from '@agento/core/hub';
import { View } from 'react-native';
import type { Props } from './session-list-types';
import { ConnectionBanner } from './status';

// Each SwiftUI ForEach owns an independent pool, even for offscreen
// sections. Use a single pool when grouping by many projects or devices.
type Heading = { heading: string; id: string };
type ListItem = HubSession | Heading;
const listKey = (item: ListItem) => ('heading' in item ? 'h/' : 's/') + item.id;
export function SessionList({ sections, plain, refresh, renderSession, empty }: Props) {
  return <View style={{ flex: 1 }}>
    <Rows sections={sections} plain={plain} refresh={refresh} renderSession={renderSession} />
    {!sections.length && <View pointerEvents="box-none" style={{ position: 'absolute', inset: 0 }}>{empty}</View>}
    <View style={{ position: 'absolute', left: 0, right: 0, top: 0 }}><ConnectionBanner /></View>
  </View>;
}
const Rows = memo(function Rows({ sections, plain, refresh, renderSession }: Pick<Props, 'sections' | 'plain' | 'refresh' | 'renderSession'>) {
  const pooled = useMemo(() => sections.length > 8
    ? sections.flatMap<ListItem>(s => [{ heading: s.title, id: s.id }, ...s.data])
    : null, [sections]);
  const render = useCallback(({ item }: { item: ListItem }) => 'heading' in item
    ? <NativeText modifiers={[font({ size: 15, weight: 'semibold' }), foregroundStyle({ type: 'hierarchical', style: 'secondary' })]}>{item.heading}</NativeText>
    : renderSession(item), [renderSession]);
  return <Host style={{ flex: 1 }}>
    <List modifiers={[listStyle(plain || pooled ? 'plain' : 'insetGrouped'), refreshable(refresh)]}>
      {pooled ? <List.ForEach data={pooled} keyExtractor={listKey} estimatedItemSize={72}>{render}</List.ForEach>
        : sections.map((section, index) => <Section key={section.id} title={section.title || undefined}>
          <List.ForEach data={section.data} keyExtractor={listKey} overscanCount={index ? 5 : 10} estimatedItemSize={78}>
            {render}
          </List.ForEach>
        </Section>)}
    </List>
  </Host>;
});

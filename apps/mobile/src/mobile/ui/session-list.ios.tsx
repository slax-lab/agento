import { memo, useCallback, useMemo } from 'react';
import { Button, Host, HStack, Image, List, Spacer, Text } from '@expo/ui/swift-ui';
import { buttonStyle, contentShape, font, foregroundStyle, lineLimit, listStyle, padding, refreshable, shapes } from '@expo/ui/swift-ui/modifiers';
import type { HubSession } from '@agento/core/hub';
import { View } from 'react-native';
import type { DisplaySection } from '../presentation';
import type { Props } from './session-list-types';
import { ConnectionBanner } from './status';

// A single recycled list keeps even completely collapsed groups visible,
// without allocating a separate SwiftUI row pool for each project.
type ListItem = HubSession | DisplaySection;
const listKey = (item: ListItem) => ('collapsed' in item ? 'h/' : 's/') + item.id;
function Heading({ section: s, toggle }: { section: DisplaySection; toggle(id: string): void }) {
  const content = <HStack spacing={8} modifiers={[padding({ vertical: 6 }), contentShape(shapes.rectangle())]}>
    {s.folder && <Image systemName={s.collapsed ? 'folder' : 'folder.fill'} size={16} color="blue" />}
    <Text modifiers={[font({ size: 15, weight: 'semibold' }), lineLimit(1)]}>{s.title}</Text>
    {(s.folder?.pinned || s.id === 'pins') && <Image systemName="pin.fill" size={12} color="secondary" />}
    <Spacer />
    <Text modifiers={[font({ size: 14 }), foregroundStyle({ type: 'hierarchical', style: 'secondary' })]}>{String(s.count)}</Text>
    {!!s.count && <Image systemName={s.collapsed ? 'chevron.right' : 'chevron.down'} size={12} color="secondary" />}
  </HStack>;
  return s.count ? <Button onPress={() => toggle(s.id)} modifiers={[buttonStyle('plain')]}>{content}</Button> : content;
}

export const SessionList = memo(function SessionList({ sections, toggleSection, refresh, renderSession, empty }: Props) {
  const rows = useMemo(() => sections.flatMap<ListItem>(s => [s, ...s.data]), [sections]);
  const render = useCallback(({ item }: { item: ListItem }) => 'collapsed' in item
    ? <Heading section={item} toggle={toggleSection} />
    : renderSession(item), [renderSession, toggleSection]);
  return <View style={{ flex: 1 }}>
    <Host style={{ flex: 1 }}>
      <List modifiers={[listStyle('plain'), refreshable(refresh)]}>
        <List.ForEach data={rows} keyExtractor={listKey} estimatedItemSize={72}>{render}</List.ForEach>
      </List>
    </Host>
    {!sections.length && <View pointerEvents="box-none" style={{ position: 'absolute', inset: 0 }}>{empty}</View>}
    <View style={{ position: 'absolute', left: 0, right: 0, top: 0 }}><ConnectionBanner /></View>
  </View>;
});

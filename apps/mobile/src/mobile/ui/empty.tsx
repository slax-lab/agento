import type { PropsWithChildren } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { IconName } from '../icon-types';
import { Icon } from '../icon';
import { color } from '../theme';

// Same composition as SwiftUI's ContentUnavailableView, rendered in the list's own scroll view.
export function Empty({ icon, title, detail, busy, children }: PropsWithChildren<{ icon?: IconName; title: string; detail?: string; busy?: boolean }>) {
  return <View style={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingVertical: 60, gap: 10 }}>
    {busy ? <ActivityIndicator size="large" /> : icon ? <Icon name={icon} size={44} color={color.tertiary} weight="light" /> : null}
    <Text style={{ fontSize: 20, fontWeight: '700', color: color.label, textAlign: 'center', marginTop: 6 }}>{title}</Text>
    {!!detail && <Text style={{ fontSize: 15, lineHeight: 21, color: color.secondary, textAlign: 'center' }}>{detail}</Text>}
    {children}
  </View>;
}

import type { PropsWithChildren } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color } from '../theme';

export function Sheet({ children }: PropsWithChildren) {
  const insets = useSafeAreaInsets();
  const list = <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 28, gap: 24 }}>{children}</ScrollView>;
  // Android apps are edge-to-edge, so the window no longer resizes for the keyboard.
  return Platform.OS === 'android' ? <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>{list}</KeyboardAvoidingView> : list;
}
export function Group({ title, footer, children }: PropsWithChildren<{ title?: string; footer?: string }>) {
  return <View style={{ gap: 6 }}>
    {!!title && <Text style={{ fontSize: 14, color: color.secondary, paddingHorizontal: 10 }}>{title}</Text>}
    <View style={{ backgroundColor: color.surface, borderRadius: 16, overflow: 'hidden' }}>{children}</View>
    {!!footer && <Text style={{ fontSize: 13, color: color.secondary, paddingHorizontal: 10 }}>{footer}</Text>}
  </View>;
}
type RowProps = { title: string; value?: string; detail?: string; icon?: string; onPress?: () => void; destructive?: boolean; chevron?: boolean; disabled?: boolean };
export function Row({ title, value, detail, onPress, destructive, disabled }: RowProps) {
  return <Pressable accessibilityRole={onPress ? 'button' : undefined} disabled={!onPress || disabled} onPress={onPress} style={({ pressed }) => ({ opacity: disabled ? 0.45 : pressed ? 0.6 : 1, padding: 15, gap: 4 })}>
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Text style={{ flex: 1, fontSize: 16, color: destructive ? color.red : onPress ? color.tint : color.label }}>{title}</Text>
      {!!value && <Text style={{ maxWidth: '60%', fontSize: 15, color: color.secondary }}>{value}</Text>}
    </View>
    {!!detail && <Text style={{ color: color.secondary }}>{detail}</Text>}
  </Pressable>;
}
export function Value({ label, children }: { label: string; children: string }) { return <Row title={label} value={children} />; }
export const Action = Row;

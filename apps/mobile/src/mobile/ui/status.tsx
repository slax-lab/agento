import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useRelay, useRelayState } from '../../relay/context';
import { Icon } from '../icon';
import { color } from '../theme';

// A slim banner shown under the navigation bar while the relay or the Mac is unavailable.
export function ConnectionBanner() {
  const { reconnect } = useRelay(), connected = useRelayState(s => s.connected), online = useRelayState(s => s.online), status = useRelayState(s => s.status);
  if (connected && online) return null;
  const waiting = /正在/.test(status);
  const label = waiting ? status : connected ? 'Mac 已离线，正在等待恢复连接' : status;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${label}，轻点重试`} onPress={reconnect} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: color.grouped, borderBottomWidth: 0.5, borderBottomColor: color.separator, opacity: pressed ? 0.95 : 1 })}>
    {waiting ? <ActivityIndicator size="small" /> : <Icon name="wifiSlash" size={14} color={color.orange} />}
    <Text style={{ flex: 1, fontSize: 13, color: color.secondary }} numberOfLines={1}>{label}</Text>
    {!waiting && <Text style={{ fontSize: 13, color: color.tint, fontWeight: '600' }}>重试</Text>}
  </Pressable>;
}
export function Dot({ tone }: { tone: 'green' | 'orange' | 'tint' | 'gray' }) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone === 'gray' ? color.tertiary : color[tone] }} />;
}

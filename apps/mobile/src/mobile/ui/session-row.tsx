import { memo } from 'react';
import { Pressable, View, Text } from 'react-native';
import { agentName, projectName, relativeTime } from '../presentation';
import { sessionStatus } from '../workflow';
import { color } from '../theme';
import { AgentIcon } from './agent-icon';
import type { SessionRowProps } from './session-row-types';

export const SessionRow = memo(function SessionRow({ session: s, hideIcon, device, offline, open }: SessionRowProps) {
  const label = sessionStatus(s, offline);
  return <Pressable accessibilityRole="button" onPress={() => open(s)} style={({ pressed }) => ({ padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: pressed ? color.fill : color.background })}>
    {!hideIcon && <AgentIcon provider={s.sourceProvider || s.provider} size={36} />}
    <View style={{ flex: 1, gap: 4 }}>
      <Text numberOfLines={1} style={{ color: color.label, fontWeight: s.unread ? '700' : '500', fontSize: 16 }}>{s.title || '新对话'}</Text>
      {!!s.preview && s.preview !== s.title && <Text numberOfLines={1} style={{ color: color.secondary }}>{s.preview.slice(0, 256)}</Text>}
      <Text numberOfLines={1} style={{ color: color.secondary, fontSize: 12 }}>{projectName(s.cwd)} · {device || agentName(s.sourceProvider || s.provider)}</Text>
    </View>
    <View style={{ alignItems: 'flex-end', gap: 6 }}>
      <Text style={{ color: color.secondary, fontSize: 12 }}>{relativeTime(s.userMessageAt || s.updatedAt)}</Text>
      <Text style={{ color: offline ? color.secondary : s.needsAttention ? color.orange : label === '失败' ? color.red : color.tint, fontSize: 12 }}>{label || (s.unread ? '●' : '')}</Text>
    </View>
  </Pressable>;
});

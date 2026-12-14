import { memo } from 'react';
import { ListItem, Text } from '@expo/ui';
import { agentName, projectName, relativeTime } from '../presentation';
import { AgentIcon } from './agent-icon';
import type { SessionRowProps } from './session-row-types';

// Android / web: Material list item. Row actions live in the chat's info sheet.
export const SessionRow = memo(function SessionRow({ session: s, device, offline, open }: SessionRowProps) {
  return <ListItem onPress={() => open(s)} supportingText={`${projectName(s.cwd)} · ${device || agentName(s.provider)}${offline ? ' · 离线' : s.needsAttention ? ' · 待处理' : s.isRunning ? ' · 进行中' : ''}`}>
    <ListItem.Leading><AgentIcon provider={s.provider} size={36} /></ListItem.Leading>
    <Text numberOfLines={1} textStyle={{ fontWeight: s.unread ? '600' : '400' }}>{s.title || '新对话'}</Text>
    <ListItem.Trailing>{s.unread && (offline || (!s.isRunning && !s.needsAttention))
      ? <Text textStyle={{ fontSize: 12, color: '#2684ff' }}>●</Text>
      : <Text textStyle={{ fontSize: 12 }}>{relativeTime(s.userMessageAt || s.updatedAt)}</Text>}</ListItem.Trailing>
  </ListItem>;
}, (a, b) => a.session === b.session && a.device === b.device && a.offline === b.offline);
export type { SessionRowProps };

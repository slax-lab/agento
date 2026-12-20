import { sessionStatus } from '../workflow';
import { memo } from 'react';
import { Button, ContextMenu, HStack, Image, RNHostView, Spacer, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import { buttonStyle, contentShape, font, foregroundStyle, lineLimit, onAppear as appear, padding, shapes, tint } from '@expo/ui/swift-ui/modifiers';
import { agentName, projectName, relativeTime } from '../presentation';
import { AgentIcon } from './agent-icon';
import type { SessionRowProps } from './session-row-types';

// One SwiftUI row: system typography, swipe actions and a context menu.
export const SessionRow = memo(function SessionRow({ session: s, hideIcon, device, offline, actions, open, act, onAppear }: SessionRowProps) {
  const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });
  const label = sessionStatus(s, offline);
  const status = label
    ? <Text modifiers={[font({ size: 12, weight: 'medium' }), offline ? secondary : foregroundStyle(s.needsAttention ? 'orange' : s.isRunning ? 'blue' : 'red'), lineLimit(1)]}>{label}</Text>
    : s.unread ? <Image systemName="circle.fill" size={9} color="blue" /> : null;
  const row = <Button onPress={() => open(s)} modifiers={[buttonStyle('plain')]}>
    <HStack spacing={12} alignment="top" modifiers={[padding({ vertical: 4 }), contentShape(shapes.rectangle())]}>
      {!hideIcon && <RNHostView matchContents><AgentIcon provider={s.sourceProvider || s.provider} size={34} /></RNHostView>}
      <VStack alignment="leading" spacing={3}>
        <HStack spacing={6}>
          <Text modifiers={[font({ size: 16, weight: s.unread ? 'semibold' : 'regular' }), lineLimit(1)]}>{s.title?.slice(0, 256) || '新对话'}</Text>
          <Spacer />
          <Text modifiers={[font({ size: 13 }), secondary]}>{relativeTime(s.userMessageAt || s.updatedAt)}</Text>
        </HStack>
        {!!s.preview && s.preview !== s.title && <Text modifiers={[font({ size: 14 }), secondary, lineLimit(1)]}>{s.preview.slice(0, 256)}</Text>}
        <HStack spacing={5}>
          <Image systemName="folder" size={11} color="secondary" />
          <Text modifiers={[font({ size: 12 }), secondary, lineLimit(1)]}>{`${projectName(s.cwd)} · ${device || agentName(s.sourceProvider || s.provider)}`}</Text>
          <Spacer />
          {status}
        </HStack>
      </VStack>
    </HStack>
  </Button>;
  return <SwipeActions modifiers={onAppear ? [appear(onAppear)] : undefined}>
    <ContextMenu>
      <ContextMenu.Items>
        <Button systemImage={s.unread ? 'envelope.open' : 'envelope.badge'} label={s.unread ? '标记为已读' : '标记为未读'} onPress={() => act(s, 'read')} />
        {actions.includes('rename') && <Button systemImage="pencil" label="重命名" onPress={() => act(s, 'rename')} />}
        {actions.includes('fork') && <Button systemImage="arrow.triangle.branch" label="复制为新对话" onPress={() => act(s, 'fork')} />}
        {actions.includes('archive') && <Button systemImage="archivebox" label="归档" onPress={() => act(s, 'archive')} />}
        {actions.includes('delete') && <Button systemImage="trash" label="删除" role="destructive" onPress={() => act(s, 'delete')} />}
      </ContextMenu.Items>
      <ContextMenu.Trigger>{row}</ContextMenu.Trigger>
    </ContextMenu>
    <SwipeActions.Actions edge="leading">
      <Button systemImage={s.unread ? 'envelope.open' : 'envelope.badge'} label={s.unread ? '已读' : '未读'} onPress={() => act(s, 'read')} modifiers={[tint('blue')]} />
    </SwipeActions.Actions>
    <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>
      {actions.includes('delete') ? <Button systemImage="trash" label="删除" role="destructive" onPress={() => act(s, 'delete')} /> : <></>}
      {actions.includes('archive') ? <Button systemImage="archivebox" label="归档" onPress={() => act(s, 'archive')} modifiers={[tint('indigo')]} /> : <></>}
    </SwipeActions.Actions>
  </SwipeActions>;
}, (a, b) => a.session === b.session && a.device === b.device && a.offline === b.offline && a.actions === b.actions && a.onAppear === b.onAppear && a.open === b.open && a.act === b.act);
export type { SessionRowProps };

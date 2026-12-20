import { memo, useContext, useState } from 'react';
import { embeddedImages } from '@agento/core/media';
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, Share, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { Item } from '@agento/core/kimi';
import { activityDetail, activityResult, activityIcon, activityKind, activitySummary, activityTitle, agentName, toolInput, userBubble, type TranscriptRow } from './presentation';
import { InlineMedia } from './inline-media';
import { Markdown, FileOpener } from './markdown';
import { AgentIcon } from './ui/agent-icon';
import { Icon } from './icon';
import { color, mono } from './theme';
import { tap } from './ui/haptics';

// Long-press opens the system action sheet, like Messages.
function messageActions(text: string, reuse: (text: string, quote: boolean) => void, user: boolean, rewind?: () => void) {
  tap();
  const options = ['复制', user ? '再次编辑' : '引用回复', '分享', ...(rewind ? ['从这里撤回'] : []), '取消'];
  const run = (i: number) => { if (i === 3) rewind?.(); if (i === 0) void Clipboard.setStringAsync(text); if (i === 1) reuse(text, !user); if (i === 2) void Share.share({ message: text }); };
  if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: options.length - 1, destructiveButtonIndex: rewind ? 3 : undefined }, run);
  else Alert.alert('消息', undefined, [
    { text: '复制', onPress: () => run(0) }, { text: options[1], onPress: () => run(1) },
    { text: rewind ? '更多' : '分享', onPress: () => rewind ? Alert.alert('更多', undefined, [
      { text: '分享', onPress: () => run(2) }, { text: '从这里撤回', onPress: rewind }, { text: '取消', style: 'cancel' },
    ]) : run(2) },
  ]);
}
function UserBubble({ item, reuse, rewind }: { rewind?: () => void; item: Item; reuse(text: string, quote: boolean): void }) {
  const { names, text, questions } = userBubble(item.text);
  const [expanded, setExpanded] = useState(false);
  if (!names.length && Array.isArray(item.attachments)) {
    for (const a of item.attachments.slice(0, 8)) if (typeof a?.name === 'string') names.push(a.name);
  }
  const [open, setOpen] = useState(false), long = text.length > 600;
  return <View style={{ alignItems: 'flex-end', paddingLeft: 48 }}>
    <InlineMedia images={embeddedImages(item)} />
    {!!names.length && <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, marginBottom: 6 }}>{names.map((n, i) => <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, backgroundColor: color.fill }}><Icon name="paperclip" size={11} /><Text numberOfLines={1} style={{ fontSize: 12, color: color.secondary, maxWidth: 180 }}>{n}</Text></View>)}</View>}
    {!!questions.length && <Pressable accessibilityRole="button" accessibilityLabel={expanded ? '收起原问题' : '展开原问题'}
      accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} hitSlop={5}
      style={{ maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 9 }}>
      <View style={{ flexShrink: 1, borderLeftWidth: 2, borderLeftColor: color.tertiary, paddingLeft: 8 }}>
        <Text numberOfLines={expanded ? undefined : 1} style={{ fontSize: 14, lineHeight: 20, color: color.secondary }}>
          {questions.map((q, i) => questions.length > 1 ? (i + 1) + '. ' + q : q).join(expanded ? '\n' : ' · ')}
        </Text>
      </View>
      <Icon name={expanded ? 'down' : 'chevron'} size={11} color={color.tertiary} />
    </Pressable>}
    {!text && rewind && <Text onPress={rewind} style={{ color: color.secondary, padding: 8 }}>从这里撤回</Text>}
    {!!text && <Pressable onLongPress={() => messageActions(text, reuse, true, rewind)} delayLongPress={300} style={{ backgroundColor: color.bubble, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9 }}>
      <Text selectable={false} numberOfLines={long && !open ? 8 : undefined} style={{ fontSize: 17, lineHeight: 24, color: color.label }}>{text}</Text>
      {long && <Text onPress={() => setOpen(!open)} style={{ fontSize: 14, color: color.tint, marginTop: 6 }}>{open ? '收起' : '显示全部'}</Text>}
    </Pressable>}
  </View>;
}
function Reply({ item, provider, header, reuse }: { item: Item; provider: string; header: boolean; reuse(text: string, quote: boolean): void }) {
  const images = embeddedImages(item);
  const text = item.text || (Array.isArray(item.questions) ? item.questions.map((q: any) => q.title || q.question).filter(Boolean).join('\n') : '');
  return <Pressable onLongPress={() => text && messageActions(text, reuse, false)} delayLongPress={350} style={{ gap: 8 }}>
    {header && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}><AgentIcon provider={provider} size={20} /><Text style={{ fontSize: 14, fontWeight: '600', color: color.secondary }}>{agentName(provider)}</Text></View>}
    <InlineMedia images={images} />
    {text ? <Markdown text={text} /> : !images.length && <Text style={{ fontSize: 17, color: color.tertiary }}>…</Text>}
  </Pressable>;
}
const Step = memo(function Step({ item }: { item: Item }) {
  const [open, setOpen] = useState(false), [tab, setTab] = useState<'output' | 'input'>('output');
  const kind = activityKind(item), title = activityTitle(item), detail = activityDetail(item), prose = item.type === 'reasoning' || item.type === 'plan';
  const openFile = useContext(FileOpener);
  const result = open && !prose ? activityResult(item) : undefined, media = result?.media;
  const output = prose ? item.text || '' : result?.text || '';
  const input = result ? toolInput(item) : '', hasOutput = !!(output || media);
  const content = prose ? output : tab === 'input' || !hasOutput ? input : output;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => { setOpen(!open); tap(); }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, opacity: pressed ? 0.5 : 1 })}>
      <Icon name={activityIcon(kind)} size={14} color={color.tertiary} />
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, color: color.secondary }}><Text style={{ fontWeight: '500' }}>{title}</Text>{detail && detail !== title ? '  ' + detail : ''}</Text>
      {item.status === 'running' && item.type !== 'reasoning' && <Text style={{ fontSize: 12, color: color.tint }}>进行中</Text>}
      <Icon name={open ? 'down' : 'chevron'} size={10} color={color.tertiary} />
    </Pressable>
    {open && (prose ? <Text selectable style={{ fontSize: 15, lineHeight: 22, color: color.secondary, paddingLeft: 22, paddingBottom: 6 }}>{output.slice(0, 24000) || '…'}</Text>
      : <View style={{ marginLeft: 22, marginBottom: 6, borderRadius: 10, backgroundColor: color.code, overflow: 'hidden' }}>
        {!!input && hasOutput && <View style={{ flexDirection: 'row', gap: 16, paddingHorizontal: 12, paddingTop: 8 }}>{(['output', 'input'] as const).map(t => <Text key={t} onPress={() => setTab(t)} style={{ fontSize: 13, fontWeight: tab === t ? '600' : '400', color: tab === t ? color.label : color.secondary }}>{t === 'output' ? '结果' : '输入'}</Text>)}<View style={{ flex: 1 }} /><Text onPress={() => { void Clipboard.setStringAsync(content); tap(); }} style={{ fontSize: 13, color: color.tint }}>复制</Text></View>}
        {tab === 'output' && media && (media.images.length
          ? <InlineMedia images={media.images} />
          : openFile && <Text accessibilityRole="link" onPress={() => openFile(media.path)} style={{ padding: 12, color: color.tint }}>查看图片</Text>)}
        {(!!content || !media) && <ScrollView style={{ maxHeight: 280 }} nestedScrollEnabled><ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false}><Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 18, color: color.secondary, padding: 12 }}>{content.slice(0, 40000) || (item.status === 'running' ? '等待工具返回…' : '没有文本输出')}</Text></ScrollView></ScrollView>}
      </View>)}
  </View>;
});
function Activity({ row }: { row: TranscriptRow }) {
  const steps = row.items.filter(i => i.type !== 'reasoning' || (i.text || '').trim() || i.status === 'running');
  const [choice, setChoice] = useState<boolean | null>(null), [count, setCount] = useState(12), open = choice ?? row.running;
  if (!steps.length) return null;
  if (steps.length === 1) return <Step item={steps[0]} />;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => { setChoice(!open); tap(); }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, opacity: pressed ? 0.5 : 1 })}>
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, color: color.secondary }}>{activitySummary(steps, row.running)}</Text>
      <Icon name={open ? 'down' : 'chevron'} size={10} color={color.tertiary} />
    </Pressable>
    {open && <View style={{ borderLeftWidth: 1, borderLeftColor: color.separator, paddingLeft: 10, marginLeft: 6 }}>
      {steps.length > count && <Text onPress={() => setCount(count + 40)} style={{ fontSize: 13, color: color.tint, paddingVertical: 6 }}>显示前面的 {steps.length - count} 步</Text>}
      {steps.slice(-count).map(s => <Step key={s.item_id} item={s} />)}
    </View>}
  </View>;
}
export const ChatRow = memo(function ChatRow({ row, provider, header, reuse, rewind }: { rewind?: (row: TranscriptRow) => void; row: TranscriptRow; provider: string; header: boolean; reuse(text: string, quote: boolean): void }) {
  const item = row.items[0];
  if (row.kind === 'user') return <UserBubble rewind={rewind && row.opener ? () => rewind(row) : undefined} item={item} reuse={reuse} />;
  if (row.kind === 'activity') return <Activity row={row} />;
  return <Reply item={item} provider={provider} header={header} reuse={reuse} />;
});

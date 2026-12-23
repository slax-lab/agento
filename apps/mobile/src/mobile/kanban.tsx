import { useCallback, useEffect, useState } from 'react';
import { Alert, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { Group, Row } from './ui/form';
import { ChoiceSheet } from './ui/choice';
import { TitleField } from './ui/title-field';
import { success } from './ui/haptics';
import { color } from './theme';

export const stageNames: Record<string, string> = {
  inbox: '收件箱',
  todo: '待办',
  active: '进行中',
  review: '待验收',
  done: '已完成',
};
const sendState: Record<string, string> = {
  waiting: '排队发送',
  sending: '发送中',
  sent: '已发送',
  error: '发送失败',
  check: '请在电脑上核对',
};
export type KanbanCard = {
  id: number;
  rev: number;
  title: string;
  stage: string;
  live?: boolean;
  status?: string;
  summary?: string;
  replyTo?: 'message' | 'comment';
  reply?: string;
  sent?: string;
};
type Act = (action: string, params: object) => Promise<boolean>;

// The owner's own controls on one card. Nothing is sent or moved without a tap.
export function CardControls({ card, act, disabled, newChat }: { card: KanbanCard; act: Act; disabled: boolean; newChat?: boolean }) {
  const [text, setText] = useState(card.reply || '');
  const [editing, setEditing] = useState(false);
  const busy = disabled || card.sent === 'waiting' || card.sent === 'sending';
  const target = card.replyTo === 'message' ? '回复原消息' : '发表任务评论';
  return (
    <>
      <Row
        title="调整阶段"
        value={stageNames[card.stage]}
        disabled={disabled || card.live}
        onPress={() =>
          Alert.alert('K-' + card.id + ' 调整到', '只改看板阶段，飞书任务按卡片上的同步设置联动。', [
            ...Object.entries(stageNames)
              .filter(([s]) => s !== card.stage)
              .map(([stage, name]) => ({ text: name, onPress: () => void act('move', { id: card.id, rev: card.rev, stage }) })),
            { text: '取消', style: 'cancel' as const },
          ])
        }
      />
      {!!card.replyTo && (editing ? (
        <View>
          <TextInput
            multiline
            maxLength={1500}
            value={text}
            onChangeText={setText}
            placeholder="回复内容"
            style={{ minHeight: 96, padding: 14, fontSize: 16, color: color.label }}
          />
          <Row
            title={target}
            disabled={busy || !text.trim()}
            onPress={() =>
              Alert.alert(target + '？', '确认后由电脑上的 toagent 发送，阶段不变。', [
                { text: '取消', style: 'cancel' },
                {
                  text: '发送',
                  onPress: () => void act('reply', { id: card.id, rev: card.rev, text }).then((ok) => ok && setEditing(false)),
                },
              ])
            }
          />
        </View>
      ) : (
        <Row
          title={card.reply ? '编辑并回复到飞书' : '回复到飞书'}
          value={card.sent ? sendState[card.sent] : undefined}
          disabled={busy}
          onPress={() => {
            setText(card.reply || '');
            setEditing(true);
          }}
        />
      ))}
      {newChat && (
        <Row
          title="新对话并关联"
          disabled={disabled || card.live}
          onPress={() => router.push({ pathname: '/new', params: { card: String(card.id), rev: String(card.rev) } })}
        />
      )}
    </>
  );
}

type Session = { cards: KanbanCard[]; others: { id: number; rev: number; title: string }[] };
// Tasks linked to one conversation, as on the desktop's right sidebar.
export function SessionKanban({ session }: { session: string }) {
  const { request } = useRelay();
  const online = useRelayState((s) => s.connected && s.online);
  const [data, setData] = useState<Session>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [pick, setPick] = useState(false);
  const act = useCallback(
    async (action: string, params: object = {}) => {
      setBusy(true);
      setError('');
      try {
        if (action === 'move' || action === 'reply') await request('kanban', { action, ...params });
        const next = await request('kanban', { action: action === 'move' || action === 'reply' ? 'session' : action, key: session, ...params });
        if (!Array.isArray(next?.cards) || !Array.isArray(next?.others)) throw Error('请在电脑上更新 toagent 和 Agento');
        setData(next);
        if (action !== 'session') success();
        return true;
      } catch (e) {
        setError(errorMessage(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [request, session],
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      if (online) void act('session');
    }, 0);
    return () => clearTimeout(timer);
  }, [online, act]);
  if (!data && !error) return null;
  return (
    <Group title="看板任务" footer="阶段只由你调整，Agent 只写回复草稿。">
      {!!error && <Row title={error} />}
      {data?.cards.map((c) => (
        <View key={c.id}>
          <Row title={'K-' + c.id + ' · ' + c.title} value={c.live ? c.status : undefined} detail={c.summary} />
          <CardControls card={c} act={act} disabled={busy || !online} />
        </View>
      ))}
      {data && !data.cards.length && <Row title="这个对话还没有关联任务" />}
      {data && (
        <>
          <TitleField placeholder="为这个对话新建任务" value={title} change={setTitle} focus={false} />
          <Row
            title="新建任务"
            disabled={busy || !online || !title.trim()}
            onPress={() => void act('create', { title: title.trim() }).then((ok) => ok && setTitle(''))}
          />
          {!!data.others.length && <Row title="关联已有任务" disabled={busy || !online} onPress={() => setPick(true)} />}
        </>
      )}
      {pick && data && (
        <ChoiceSheet
          title="关联已有任务"
          rows={data.others.map((c) => ({ id: String(c.id), label: 'K-' + c.id + ' · ' + c.title }))}
          selected=""
          close={() => setPick(false)}
          onSelect={(id) => {
            const c = data.others.find((x) => String(x.id) === id);
            if (c) void act('link', { id: c.id, rev: c.rev });
          }}
        />
      )}
    </Group>
  );
}

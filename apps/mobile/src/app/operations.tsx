import { Schedules } from '../mobile/remote-tools';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRelay, useRelayState } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { Group, Row, Sheet } from '../mobile/ui/form';
import { agentName, forwardingRows, type ForwardingPeer as Peer } from '../mobile/presentation';
import { CardControls } from '../mobile/kanban';

type Rule = {
  id: string;
  label: string;
  enabled: boolean;
  model: string;
  kind: string;
  keyword: string;
  worktree: boolean;
  semantic?: boolean;
  retries?: number;
  minutes?: number;
};
type Card = {
  id: number;
  rev: number;
  stage: string;
  title: string;
  status?: string;
  error?: string;
  pending: boolean;
  live?: boolean;
  reviewable?: boolean;
  waitingFor?: number;
  next?: number;
  attempt?: number;
  key?: string;
  summary?: string;
  replyTo?: 'message' | 'comment';
  reply?: string;
  sent?: string;
  choices: string[];
};
type Board = { concurrency?: number; available: boolean; revision: string; cards: Card[]; rules: Rule[] };
const kinds: Record<string, string> = {
  local: '本机',
  task: '飞书任务',
  dm: '私聊',
  group: '群监控',
  mention: '群提及',
  issue: 'Issue',
  pr: 'PR',
};
export default function Operations() {
  const forwarding = useLocalSearchParams<{ view?: string }>().view === 'forwarding';
  const { credentials } = useRelay();
  const online = useRelayState((s) => s.connected && s.online);
  return <OperationsView key={credentials?.hostId + String(online)} forwarding={forwarding} />;
}
function OperationsView({ forwarding }: { forwarding: boolean }) {
  const { request } = useRelay();
  const schedules=useRelayState(s=>s.workspace.features.includes('schedules'));
  const online = useRelayState((s) => s.connected && s.online);
  const rows = useRelayState((s) => s.snapshot.sessions);
  const [board, setBoard] = useState<Board>(),
    [peers, setPeers] = useState<Peer[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [folded, fold] = useState<string[]>([]);
  const generation = useRef(0);
  const load = useCallback(
    async (action = 'list', params: object = {}) => {
      const seq = ++generation.current;
      setBusy(true);
      setError('');
      try {
        const data = await request(forwarding ? 'forwarding' : 'kanban', { action, ...params });
        if (seq !== generation.current) return;
        if (forwarding) setPeers(Array.isArray(data) ? data : []);
        else if (data?.available && (!Array.isArray(data.cards) || !Array.isArray(data.rules))) throw Error('请在电脑上更新 toagent 和 Agento');
        else setBoard(data);
      } catch (e) {
        if (seq === generation.current) setError(errorMessage(e));
      } finally {
        if (seq === generation.current) setBusy(false);
      }
    },
    [request, forwarding],
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      if (online) void load();
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [load, online]);
  const confirm = (title: string, action: string, params: object) =>
    Alert.alert(
      title,
      action === 'review'
        ? '将更新电脑上的任务状态，并按已配置的联动发送飞书回复、评论或同步任务。'
        : '操作将同步到配对的电脑。',
      [
        { text: '取消', style: 'cancel' },
        { text: '确认', onPress: () => void load(action, params) },
      ],
    );
  const open = (key: string) => router.push({ pathname: '/chat/[key]', params: { key } });
  const waiting = rows.filter((r) => r.needsAttention);
  const cards = board?.cards || [];
  const stages = [
    ['review', '待验收'],
    ['active', '进行中'],
    ['inbox', '收件箱'],
    ['todo', '待办'],
  ];
  return (
    <>
      <Stack.Screen options={{ title: forwarding ? '电脑转发' : '自动任务与审批' }} />
      <Sheet>
        <Group>
          <Row
            title={!online ? '电脑未连接' : busy ? '正在同步…' : '刷新'}
            detail={error}
            onPress={() => void load()}
            disabled={busy || !online}
          />
        </Group>
        {forwarding ? (
          <Group title="已接入的转发" footer="移除只会断开电脑间的转发，保留原始对话。请在电脑端新增配对。">
            {!busy && !peers.length && <Row title="暂无转发" />}
            {peers.map((p) => (
              <View key={p.id}>
                <Row
                  title={p.label || agentName(p.provider)}
                  value={p.online ? '在线' : '离线'}
                />
                {forwardingRows(p).map(({provider, title, value, detail}) => (
                  <Row key={provider} title={title} value={value} detail={detail} />
                ))}
                <Row
                  title="移除转发"
                  destructive
                  disabled={busy || !online}
                  onPress={() => confirm('移除 ' + p.label + ' 的转发？', 'remove', { id: p.id })}
                />
              </View>
            ))}
          </Group>
        ) : (
          <>
            <Group title={'待处理 · ' + waiting.length}>
              {!waiting.length && <Row title="暂无待处理请求" />}
              {waiting.map((s) => (
                <Row
                  key={s.id}
                  title={s.title || agentName(s.provider)}
                  value={s.pendingKind === 'question' ? '回答' : '审批'}
                  onPress={() => open(s.id)}
                />
              ))}
            </Group>
            {board?.available === false && (
              <Group>
                <Row title="请在电脑上启用新版 toagent" />
              </Group>
            )}
            {board?.available && (
              <>
                <Group title="自动处理规则" footer="规则按优先级排列。停用规则会取消其排队任务。">
                  {!board.rules.length && <Row title="在电脑上添加规则后可在这里管理" />}
                  {!!board.concurrency && (
                    <Row
                      title="同时执行"
                      value={board.concurrency + ' 个任务'}
                      disabled={busy || !online}
                      onPress={() =>
                        Alert.alert('并发任务上限', '修改后将在电脑生效。', [
                          ...[1, 2, 3, 4, 5, 6].map((value) => ({
                            text: value + ' 个任务',
                            onPress: () => void load('setConcurrency', { revision: board.revision, value }),
                          })),
                          { text: '取消', style: 'cancel' },
                        ])
                      }
                    />
                  )}
                  {board.rules.map((r, i) => (
                    <View key={r.id}>
                      <Row
                        key={r.id}
                        title={i + 1 + ' · ' + r.label}
                        value={r.enabled ? '已启用' : '已暂停'}
                        detail={[
                          kinds[r.kind],
                          r.keyword,
                          r.model,
                          r.semantic ? '语义分派' : '',
                          r.retries ? r.retries + ' 次重试' : '',
                          r.minutes ? r.minutes + ' 分钟超时' : '',
                          r.worktree ? '独立工作树' : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        disabled={busy || !online}
                        onPress={() =>
                          confirm((r.enabled ? '暂停' : '启用') + r.label + '？', 'toggleRule', {
                            revision: board.revision,
                            id: r.id,
                            enabled: !r.enabled,
                          })
                        }
                      />
                      {i > 0 && !!board.concurrency && (
                        <Row
                          title="提高优先级"
                          disabled={busy || !online}
                          onPress={() =>
                            confirm('上移规则「' + r.label + '」？', 'moveRule', {
                              revision: board.revision,
                              id: r.id,
                              direction: -1,
                            })
                          }
                        />
                      )}
                    </View>
                  ))}
                </Group>
                <Group title="Kanban · 未完成任务" footer="最多显示 120 条，待验收和排队任务优先。">
                  {!cards.length && <Row title="暂无未完成任务" />}
                  {stages.map(([stage, label]) => {
                    const group = cards.filter((c) => c.stage === stage);
                    if (!group.length) return null;
                    const closed = folded.includes(stage);
                    return (
                      <View key={stage}>
                        <Row
                          title={label + ' · ' + group.length}
                          value={closed ? '展开' : '收起'}
                          onPress={() =>
                            fold((old) => (closed ? old.filter((x) => x !== stage) : [...old, stage]))
                          }
                        />
                        {!closed &&
                          group.map((c) => (
                            <View key={c.id}>
                              <Row
                                title={'K-' + c.id + ' · ' + c.title}
                                detail={
                                  c.error ||
                                  (c.next
                                    ? '第 ' + c.attempt + ' 次重试 · ' + new Date(c.next).toLocaleTimeString()
                                    : c.summary)
                                }
                                value={
                                  c.waitingFor ? '等待 K-' + c.waitingFor : c.pending ? '排队中' : c.status
                                }
                                onPress={c.key ? () => open(c.key!) : undefined}
                              />
                              {c.reviewable && (
                                <>
                                  <Row
                                    title="通过验收"
                                    disabled={busy || !online}
                                    onPress={() =>
                                      confirm('确认完成 K-' + c.id + '？', 'review', {
                                        id: c.id,
                                        rev: c.rev,
                                        decision: 'accept',
                                      })
                                    }
                                  />
                                  <Row
                                    title="退回待办"
                                    disabled={busy || !online}
                                    onPress={() =>
                                      confirm('退回 K-' + c.id + ' 至待办？', 'review', {
                                        id: c.id,
                                        rev: c.rev,
                                        decision: 'return',
                                      })
                                    }
                                  />
                                </>
                              )}
                              <CardControls
                                card={c}
                                disabled={busy || !online}
                                newChat={!c.key}
                                act={async (action, params) => {
                                  await load(action, params);
                                  return true;
                                }}
                              />
                              {c.pending && (
                                <Row
                                  title="取消排队"
                                  destructive
                                  disabled={busy || !online}
                                  onPress={() =>
                                    confirm('取消任务排队？', 'cancelAuto', { id: c.id, rev: c.rev })
                                  }
                                />
                              )}
                              {board.rules
                                .filter((r) => c.choices.includes(r.id))
                                .map((r) => (
                                  <Row
                                    key={r.id}
                                    title={'按规则处理 · ' + r.label}
                                    disabled={busy || !online}
                                    onPress={() =>
                                      confirm('使用电脑上配置的规则执行此任务？', 'queue', {
                                        id: c.id,
                                        rev: c.rev,
                                        rule: r.id,
                                        revision: board.revision,
                                      })
                                    }
                                  />
                                ))}
                            </View>
                          ))}
                      </View>
                    );
                  })}
                </Group>
              </>
            )}
          </>
        )}
        {online&&!forwarding&&schedules&&<Schedules/>}
      </Sheet>
    </>
  );
}

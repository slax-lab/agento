import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { errorMessage } from '@agento/transport/protocol';
import { useRelay } from '../relay/context';
import { Group, Row } from './ui/form';
import { TitleField } from './ui/title-field';

const titles: Record<string, string> = {
  timeline: '事件回放',
  plugins: '插件',
  search: '搜索本设备',
  branches: '会话分支',
  queue: '排队消息',
  voices: '可用语音',
  attachments: '关联附件',
  realtime: '实时记录',
};
type Query = { op: string; child?: string; id?: string; text?: string };
export function SessionTools({ session, actions }: { session: string; actions: string[] }) {
  const [text, set] = useState('');
  const options = Object.keys(titles).filter((op) => actions.includes(op));
  if (!options.length) return null;
  return (
    <Group title="Agent 原生工具">
      {options.map((op) => (
        <ToolDetail
          key={op}
          session={session}
          title={titles[op]}
          query={{ op, ...(op === 'search' && { text: text.trim() }) }}
        >
          {op === 'search' && (
            <TitleField placeholder="输入搜索内容" value={text} change={set} focus={false} />
          )}
        </ToolDetail>
      ))}
    </Group>
  );
}
export function ToolDetail({
  session,
  title,
  value,
  detail,
  query,
  children,
}: {
  session: string;
  title: string;
  value?: string;
  detail?: string;
  query?: Query;
  children?: React.ReactNode;
}) {
  const { request } = useRelay();
  const [page, show] = useState<{ rows: any[]; cursor?: string | number }>(),
    [busy, lock] = useState(false);
  const load = async (cursor?: string | number) => {
    if (!query || busy) return;
    if (query.op === 'search' && !query.text) {
      Alert.alert('请先输入搜索内容');
      return;
    }
    lock(true);
    try {
      const r = await request('sessionTools', { key: session, ...query, cursor });
      const rows =
        r.rows ??
        r.turns?.flatMap((t: any) =>
          t.items
            .filter((i: any) => i.type !== 'reasoning')
            .map((i: any) => ({
              name: i.name || (i.type === 'user_message' ? '用户' : 'Agent'),
              text: i.text || i.output,
            })),
        ) ??
        (r.output ? [{ name: '任务输出', text: r.output }] : []);
      show({ rows, cursor: r.cursor });
    } catch (e) {
      Alert.alert('无法读取', errorMessage(e));
    } finally {
      lock(false);
    }
  };
  return (
    <>
      {children}
      <Row
        title={title}
        detail={detail}
        value={busy ? '读取中…' : page ? '收起' : value}
        onPress={query ? () => (page ? show(undefined) : void load()) : undefined}
      />
      {page && (
        <>
          {!page.rows.length && <Row title="暂无记录" />}
          {page.rows.map((r, i) => (
            <Row
              key={i}
              title={String(r.name || r.title || r.type || r.id || '记录')}
              detail={String(r.text || r.description || r.label || r.path || '')}
              value={r.enabled == null ? undefined : r.enabled ? '已启用' : '未启用'}
            />
          ))}
          {page.cursor != null && (
            <Row title="下一页" disabled={busy} onPress={() => void load(page.cursor)} />
          )}
          <Row title="重新读取" disabled={busy} onPress={() => void load()} />
        </>
      )}
    </>
  );
}

type Schedule = {
  id: string;
  title: string;
  prompt: string;
  status: string;
  updatedAt?: string;
  executionActive?: boolean;
};
export function Schedules() {
  const { request } = useRelay();
  const [page, set] = useState<{ items: Schedule[]; total: number }>(),
    [error, fail] = useState(''),
    [busy, lock] = useState(true);
  const [query, setQuery] = useState({ offset: 0 });
  function refresh(next: { offset: number }) {
    lock(true);
    fail('');
    setQuery(next);
  }
  useEffect(() => {
    let live = true;
    request('schedules', { action: 'schedules', offset: query.offset })
      .then((v) => {
        if (!live) return;
        if (!v.items.length && query.offset) refresh({ offset: 0 });
        else set(v);
      })
      .catch((e) => {
        if (live) fail(errorMessage(e));
      })
      .finally(() => {
        if (live) lock(false);
      });
    return () => {
      live = false;
    };
  }, [query, request]);
  const act = (s: Schedule, action: string, label: string) =>
    Alert.alert(label + '「' + s.title + '」？', s.prompt, [
      { text: '取消', style: 'cancel' },
      {
        text: label,
        onPress: () => {
          lock(true);
          request('schedules', {
            action,
            id: s.id,
            expectedUpdatedAt: s.updatedAt ?? null,
            confirm: s.id,
            active: s.status !== 'active',
          })
            .then(() => refresh({ ...query }))
            .catch((e) => {
              fail(errorMessage(e));
              lock(false);
            });
        },
      },
    ]);
  return (
    <Group title="DSH 定时任务">
      <Row
        title={busy ? '正在读取…' : '刷新定时任务'}
        value={String(page?.total ?? '')}
        detail={error}
        disabled={busy}
        onPress={() => refresh({ ...query })}
      />
      {page?.items.map((s) => (
        <Row
          key={s.id}
          title={s.title}
          detail={s.prompt}
          disabled={busy}
          value={
            s.executionActive
              ? '运行中'
              : s.status === 'active'
                ? '已启用'
                : s.status === 'paused'
                  ? '已暂停'
                  : '已结束'
          }
          onPress={() => {
            const toggle = s.status === 'active' ? '暂停' : '恢复';
            Alert.alert(s.title, s.prompt, [
              { text: '取消', style: 'cancel' },
              ...(!s.executionActive
                ? [{ text: '立即运行', onPress: () => act(s, 'runSchedule', '立即运行') }]
                : []),
              ...(s.status !== 'ended'
                ? [{ text: toggle, onPress: () => act(s, 'editSchedule', toggle) }]
                : []),
            ]);
          }}
        />
      ))}
      {query.offset > 0 && (
        <Row disabled={busy} title="上一页" onPress={() => refresh({ offset: query.offset - 100 })} />
      )}
      {page && page.total > query.offset + 100 && (
        <Row disabled={busy} title="下一页" onPress={() => refresh({ offset: query.offset + 100 })} />
      )}
    </Group>
  );
}

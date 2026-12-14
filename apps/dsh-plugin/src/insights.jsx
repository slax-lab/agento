import React, { useId, useState } from 'react';
import {
  Button,
  IconDataOutlineRegular,
  IconRefreshOutlineRegular,
  SegmentedControl,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { Status, useRequest } from './requests.jsx';
import { brandIcon } from './brand.mjs';

const insightTitle = '上下文洞察';

const categories = { user: '提问', assistant: '回复', tool: '工具与文件', agents: '协作', system: '系统' };
const states = {
  running: '进行中',
  inProgress: '进行中',
  in_progress: '进行中',
  active: '进行中',
  pending: '等待中',
  accepted: '已接收',
  submitting: '提交中',
  completed: '已完成',
  ended: '已结束',
  stopped: '已停止',
  failed: '失败',
  errored: '出错',
  interrupted: '已打断',
  needs_attention: '待处理',
  shutdown: '已关闭',
  idle: '空闲',
  unknown: '待确认',
};
const state = (value) => states[value] || value || '未上报';
const fmt = (n) => (n == null ? '—' : n.toLocaleString('zh-CN'));
const width = (n, max) => Math.min(100, max ? (n / max) * 100 : 0) + '%';
const percent = (w) =>
  w?.total ? (w.estimated ? '约 ' : '') + Math.round((100 * w.used) / w.total) + '%' : '未上报';
const time = (value) => {
  if (!value) return '';
  const d = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isFinite(+d)
    ? d.toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';
};

function Refresh({ query }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="刷新洞察"
      title="刷新洞察"
      disabled={query.busy}
      icon={<IconRefreshOutlineRegular size={15} />}
      onClick={() => query.load()}
    />
  );
}

function Header({ title, detail, query, back, child }) {
  return (
    <>
      <div className="aci-head">
        {back && (
          <button className="aci-link" onClick={back}>
            ‹ {child ? '主会话' : '全部会话'}
          </button>
        )}
        <div>
          <h2 title={title}>{title}</h2>
          {detail && <small title={detail}>{detail}</small>}
        </div>
        <Refresh query={query} />
      </div>
      <Status {...query} />
    </>
  );
}

function Meter({ data }) {
  const w = data.window,
    u = data.usage;
  const chars = Object.values(data.parts).reduce((a, b) => a + b, 0);
  return (
    <>
      <div className="aci-window">
        <svg width="84" height="84" viewBox="0 0 88 88" aria-hidden="true">
          <circle cx="44" cy="44" r="37" className="aci-track" />
          {w?.used > 0 && (
            <circle
              cx="44"
              cy="44"
              r="37"
              pathLength="100"
              strokeDasharray={Math.min((w.used / w.total) * 100, 100) + ' 100'}
              strokeLinecap="round"
              transform="rotate(-90 44 44)"
              className={w.used / w.total > 0.85 ? 'aci-warn' : ''}
            />
          )}
          <text x="44" y="48" textAnchor="middle">
            {w ? percent(w) : '—'}
          </text>
        </svg>
        <div>
          <h3>上下文窗口</h3>
          <div className="aci-total">
            {w ? fmt(w.used) + ' / ' + fmt(w.total) : '未上报窗口用量'} {w && <small>Token</small>}
          </div>
          <small>
            {data.compacting
              ? '正在压缩上下文'
              : w
                ? '剩余 ' + fmt(Math.max(0, w.total - w.used)) + ' Token'
                : '仅显示已加载的记录'}
          </small>
        </div>
      </div>
      {u && (
        <div className="aci-block">
          <div className="aci-row">
            <h3>{data.cumulative ? '会话用量' : '已上报的 ' + data.measured + ' 轮用量'}</h3>
            <small>Token</small>
          </div>
          <div className="aci-metrics">
            {[
              ['合计', u.total],
              ['输入', u.input],
              ['命中缓存', u.cached],
              ['输出', u.output],
            ].map(([k, n]) => (
              <div key={k}>
                <small>{k}</small>
                <b>{fmt(n)}</b>
              </div>
            ))}
          </div>
          {u.cached > 0 && <small>命中缓存已计入输入，命中率 {percent({ used: u.cached, total: u.input })}</small>}
        </div>
      )}
      {chars > 0 && (
        <div className="aci-block">
          <div className="aci-row">
            <h3>已加载内容</h3>
            <small>{fmt(chars)} 字符</small>
          </div>
          <div className="aci-stack">
            {Object.keys(categories).map((k) => (
              <i key={k} data-kind={k} style={{ width: width(data.parts[k], chars) }} />
            ))}
          </div>
          <div className="aci-legend">
            {Object.entries(categories)
              .filter(([k]) => data.parts[k])
              .map(([k, name]) => (
                <span key={k}>
                  <i data-kind={k} />
                  {name} <b>{fmt(data.parts[k])}</b>
                </span>
              ))}
          </div>
          <small>按消息和工具文本统计，未计入图片数据与隐藏推理。</small>
        </div>
      )}
    </>
  );
}

function Timeline({ data }) {
  const [picked, pick] = useState(null),
    [mode, setMode] = useState('chars');
  const [filter, setFilter] = useState('all'),
    [needle, setNeedle] = useState('');
  const selected = data.turns.find((t) => t.id === picked);
  const series = data.turns.slice(-48);
  const value = (t) => (mode === 'chars' ? t.chars : t.window?.used);
  const max = Math.max(1, ...series.map((t) => value(t) || 0));
  const records = data.events.filter(
    (e) =>
      (!selected || selected.number === e.number) &&
      (filter === 'all' || e.category === filter) &&
      (e.label + ' ' + e.detail).toLowerCase().includes(needle.trim().toLowerCase()),
  );
  const summary = selected || series.at(-1);
  const [limit, more] = useState(20);
  if (!series.length) return <p>还没有轮次记录。</p>;
  return (
    <>
      <div className="aci-block">
        <div className="aci-row">
          <h3>轮次变化</h3>
          {series.some((t) => t.window) && (
            <select aria-label="变化指标" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="chars">可见字符</option>
              <option value="window">窗口 Token</option>
            </select>
          )}
        </div>
        <div className="aci-bars">
          {series.map((t) => {
            const hint = '第 ' + t.number + ' 轮 · ' + fmt(value(t)) + (mode === 'chars' ? ' 字符' : ' Token');
            return (
              <button
                key={t.id}
                type="button"
                title={hint}
                aria-label={hint}
                aria-pressed={picked === t.id}
                onClick={() => pick(picked === t.id ? null : t.id)}
              >
                {value(t) != null && (
                  <span style={{ height: width(value(t), max) }}>
                    {mode === 'chars' ? (
                      Object.keys(categories).map((k) => (
                        <i key={k} data-kind={k} style={{ height: width(t.parts[k], t.chars) }} />
                      ))
                    ) : (
                      <i className="aci-used" />
                    )}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="aci-row">
          <small>
            最近 {series.length} 轮 · {mode === 'chars' ? '每轮字符数' : '仅显示已观测的窗口用量'}
          </small>
          {selected && (
            <button className="aci-link" onClick={() => pick(null)}>
              显示全部轮次
            </button>
          )}
        </div>
        <div className="aci-note">
          <strong>第 {summary.number} 轮</strong>　{summary.title || state(summary.status)}
          <small>
            {[
              time(summary.time),
              fmt(summary.chars) + ' 字符',
              summary.tools + ' 次工具调用',
              summary.usage && fmt(summary.usage.total) + ' Token',
              summary.window && '窗口 ' + percent(summary.window),
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </div>
      </div>
      <div className="aci-block">
        <div className="aci-row">
          <h3>上下文事件</h3>
          <small>
            {data.tools} 次工具调用 · {data.files} 项文件改动
          </small>
        </div>
        <div className="aci-filter">
          <input
            type="search"
            placeholder="搜索消息、命令或文件"
            aria-label="搜索上下文事件"
            value={needle}
            onChange={(e) => setNeedle(e.target.value)}
          />
          <select aria-label="事件类型" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">全部事件</option>
            {Object.entries(categories).map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        </div>
        {records.slice(0, limit).map((e, i) => (
          <div key={i} className="aci-event">
            <div className="aci-row">
              <strong>
                <i data-kind={e.category} />
                {e.label}
              </strong>
              <small>
                第 {e.number} 轮 · {fmt(e.size)} 字符
              </small>
            </div>
            {e.detail && <p>{e.detail}</p>}
          </div>
        ))}
        {!records.length && <small>没有匹配的事件</small>}
        {records.length > limit && (
          <button className="aci-link" onClick={() => more(limit + 20)}>
            显示更多
          </button>
        )}
        <small>显示最近 {data.events.length} 条事件摘要，轮次从已加载的第一轮开始计数。</small>
      </div>
    </>
  );
}

function SessionFleet({ data, sid, ...props }) {
  const q = useRequest('tools', { action: 'contextFleet', sessionId: sid }, (d) =>
    data.online &&
    (data.running ||
      d.jobs.length ||
      d.links.some((t) => ['submitting', 'accepted', 'running'].includes(t.status)))
      ? 15000
      : false,
  );
  const extra = q.error ? null : q.data;
  const jobs = data.jobs.concat(extra?.jobs || []);
  return (
    <>
      <div className="aci-row">
        <small>{!data.online ? '设备离线，显示最近一次的任务记录' : '跨设备调度与后台终端'}</small>
        <button className="aci-link" onClick={() => q.load()} disabled={q.busy}>
          刷新任务
        </button>
      </div>
      <Status {...q} />
      {extra?.note && <small>{extra.note}</small>}
      <Fleet
        {...props}
        data={{ ...data, links: extra?.links || [], jobs, jobCount: data.jobCount + (extra?.jobs.length || 0) }}
      />
    </>
  );
}

function Fleet({ data, inspect, open, child }) {
  const n = data.children.length + data.links.length;
  return (
    <>
      <div className="aci-block">
        <div className="aci-row">
          <h3>Agent 协作</h3>
          <small>
            {data.childCount} 个子 Agent · {data.links.length} 项调度
          </small>
        </div>
        <div className="aci-tree">
          <strong>{data.agent || '当前 Agent'}</strong>
          <small>{[data.model, data.device].filter(Boolean).join(' · ')}</small>
          {data.children.map((a) => (
            <button className="aci-branch" key={a.id} disabled={!data.online || child} onClick={() => inspect(a)}>
              <span className="aci-row">
                <strong>{a.name}</strong>
                <small>
                  {state(a.status)}
                  {!child && data.online ? ' ›' : ''}
                </small>
              </span>
              {a.model && <small>{[a.model, a.effort].filter(Boolean).join(' · ')}</small>}
              {a.prompt && <p>{a.prompt}</p>}
              {a.message && <p>回报 · {a.message}</p>}
            </button>
          ))}
          {data.links.map((t) => (
            <button className="aci-branch" key={t.id} disabled={!t.target} onClick={() => open(t.target)}>
              <span className="aci-row">
                <strong>
                  {t.incoming ? '来自' : '委派给'} {t.name}
                </strong>
                <small>
                  {state(t.status)}
                  {t.target ? ' ›' : ''}
                </small>
              </span>
              {t.detail && <p>{t.detail}</p>}
            </button>
          ))}
        </div>
        {!n && <small>当前记录中没有子 Agent 或跨设备调度。</small>}
      </div>
      <div className="aci-block">
        <div className="aci-row">
          <h3>任务记录</h3>
          <small>{data.jobCount} 项</small>
        </div>
        {data.jobs.map((j) => (
          <div key={j.id} className="aci-event">
            <div className="aci-row">
              <strong>{j.name}</strong>
              <small>{state(j.status)}</small>
            </div>
            <small>
              {j.background ? '后台 · ' : ''}
              {j.owner === 'main' ? '主 Agent' : j.owner}
            </small>
            {j.message && <p>{j.message}</p>}
          </div>
        ))}
        {!data.jobs.length && <small>当前记录中没有后台任务。</small>}
      </div>
    </>
  );
}

function Detail({ sid, ctx, agent, back, section, setSection, inspect, pages, setPages }) {
  const q = useRequest(
    'tools',
    { action: 'contextInsight', sessionId: sid, child: agent?.id, cursor: pages.at(-1) },
    (d) => (agent ? false : !d.ready ? 1000 : d.running ? 2500 : 12000),
  );
  const d = q.error ? null : q.data;
  const controlId = useId();
  const go = (id) => ctx.uiWorkspace.openSession(id);
  const detail =
    d &&
    [
      d.agent,
      d.device,
      d.model || agent?.model,
      d.effort || agent?.effort,
      d.online === false ? '离线缓存' : d.running ? '进行中' : '',
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <>
      <Header
        title={agent?.name || d?.title || insightTitle}
        detail={detail}
        query={q}
        back={back}
        child={agent}
      />
      {agent && (pages.length > 0 || d?.more) && (
        <div className="aci-row">
          <button
            className="aci-link"
            disabled={!pages.length || q.busy}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            较新记录
          </button>
          <small>子 Agent · 第 {pages.length + 1} 页</small>
          <button
            className="aci-link"
            disabled={!d?.more || q.busy}
            onClick={() => setPages([...pages, d.cursor])}
          >
            更早记录
          </button>
        </div>
      )}
      {d &&
        (d.ready === false ? (
          <p role="status">正在读取对话记录…</p>
        ) : (
          <>
            <SegmentedControl
              id={controlId}
              label="洞察视图"
              value={section}
              options={[
                { value: 'summary', label: '概览' },
                { value: 'timeline', label: '时间线' },
                { value: 'fleet', label: '协作' + (d.childCount ? ' ' + d.childCount : '') },
              ]}
              onChange={setSection}
            />
            {section === 'summary' ? (
              <>
                {!d.count && !d.online && !agent && <small>此设备离线，本机还没有这条对话的缓存。</small>}
                <Meter data={d} />
                <div className="aci-shortcuts">
                  <button onClick={() => setSection('timeline')}>
                    <b>{fmt(d.count)}</b>已加载轮次
                  </button>
                  <button onClick={() => setSection('fleet')}>
                    <b>{fmt(d.childCount)}</b>子 Agent
                  </button>
                  <button onClick={() => setSection('timeline')}>
                    <b>{fmt(d.tools)}</b>工具调用
                  </button>
                </div>
              </>
            ) : section === 'timeline' ? (
              <Timeline data={d} />
            ) : agent ? (
              <Fleet data={{ ...d, links: [] }} child />
            ) : (
              <SessionFleet sid={sid} data={d} open={go} inspect={inspect} />
            )}
            {!agent && d.more && (
              <div className="aci-row">
                <small>还有更早的对话记录</small>
                {d.online && (
                  <button className="aci-link" disabled={q.busy} onClick={() => q.load({ older: true })}>
                    加载更早记录
                  </button>
                )}
              </div>
            )}
          </>
        ))}
    </>
  );
}

// The native statistics store deduplicates protocol snapshots and usage events.
// This endpoint only reads local records when refresh is not set.
function Usage({ query, period, onPeriod }) {
  const id = useId();
  return (
    <div className="aci-block">
      <div className="aci-row aci-range">
        <h3>Token 用量</h3>
        <SegmentedControl id={id} label="统计范围" value={period} onChange={onPeriod}
          options={['今天', '7 天', '30 天'].map(value => ({ value, label: value }))} />
      </div>
      <Status {...query} />
      {!query.error && query.data && (query.data.total
        ? <UsageChart key={period} data={query.data} />
        : <small>这段时间还没有同步到用量记录。</small>)}
    </div>
  );
}

function UsageChart({ data: d }) {
  const [picked, setPicked] = useState(null);
  const days = d.days || [];
  const peak = Math.max(1, ...days.map((x) => x.total));
  const date = (day) =>
    new Date(day.date * 1000).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  const selected = days.find((x) => x.date === picked);
  const cache = d.input && d.cached != null ? Math.round(100 * d.cached / d.input) + '%' : '—';
  return (
    <>
      <div className="aci-metrics aci-use">
        <div><small>合计</small><b>{fmt(d.total)}</b></div>
        <div><small>输入</small><b>{fmt(d.input)}</b></div>
        <div><small>输出</small><b>{fmt(d.output)}</b></div>
        <div title={'缓存输入 ' + fmt(d.cached)}><small>输入缓存命中率</small><b>{cache}</b></div>
      </div>
      {days.length > 1 && <div className="aci-week" style={{ '--days': days.length }}>
        {days.map((day, i) => (
          <button
            key={day.date}
            aria-label={date(day) + ' · ' + fmt(day.total) + ' Token'}
            aria-pressed={picked === day.date}
            onClick={() => setPicked(picked === day.date ? null : day.date)}
            title={date(day) + ' · ' + fmt(day.total) + ' Token'}
          >
            <span>
              <i style={{ height: width(day.total, peak) }} />
            </span>
            <small>{days.length <= 7 || i % 7 === 2 ? date(day) : ''}</small>
          </button>
        ))}
      </div>}
      {selected && <small role="status">{date(selected)} · {fmt(selected.total)} Token</small>}
      <div className="aci-legend">
        {(d.agents || []).slice(0, 6).map((a, i) => (
          <span key={i}>
            {a.name} <b>{fmt(a.total)}</b>
          </span>
        ))}
      </div>
      <small>
        统计全部 Agent 在本机已同步的带日期记录。
        {d.estimate && '其中 ' + fmt(d.priced) + ' Token 估算费用为 ' + d.estimate + '。'}
      </small>
    </>
  );
}

function Overview({ ctx, choose, filters, change }) {
  const { filter, search, limit, device, period } = filters;
  const usage = useRequest('usage', { period });
  const q = useRequest('tools', { action: 'contextOverview' }, () => 15000);
  const rows = q.error ? [] : q.data || [];
  const agents = [...new Set(rows.map((r) => r.agent))];
  const deviceNames = new Map(rows.map((r) => [r.deviceId, r.device]));
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (!filter || filter === r.agent) &&
      (!device || device === r.deviceId) &&
      (!query || [r.title, r.device, r.model].join(' ').toLowerCase().includes(query)),
  );
  return (
    <>
      <Header
        title={insightTitle}
        detail={'Agent Connect · ' + agents.length + ' 类 Agent · ' + deviceNames.size + ' 个连接'}
        query={{
          ...q,
          load: () => {
            q.load();
            usage.load();
          },
        }}
      />
      <div className="aci-metrics">
        <div>
          <small>全部会话</small>
          <b>{fmt(rows.length)}</b>
        </div>
        <div>
          <small>已观测窗口</small>
          <b>{fmt(rows.filter((r) => r.context).length)}</b>
        </div>
        <div>
          <small>进行中</small>
          <b>{rows.filter((s) => s.online && s.running).length}</b>
        </div>
        <div>
          <small>离线缓存</small>
          <b>{rows.filter((s) => !s.online).length}</b>
        </div>
      </div>
      <Usage query={usage} period={period} onPeriod={period => change({ period })} />
      <div className="aci-row aci-list-title">
        <h3>会话明细</h3>
        <small>{fmt(filtered.length)} 条会话</small>
      </div>
      <div className="aci-filter aci-search">
        <input
          type="search"
          aria-label="搜索会话"
          placeholder="搜索对话、设备或模型"
          value={search}
          onChange={(e) => change({ search: e.target.value, limit: 30 })}
        />
        <select aria-label="筛选 Agent" value={filter} onChange={(e) => change({ filter: e.target.value, limit: 30 })}>
          <option value="">全部 Agent</option>
          {agents.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select aria-label="筛选设备" value={device} onChange={(e) => change({ device: e.target.value, limit: 30 })}>
          <option value="">全部设备</option>
          {[...deviceNames].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div>
        {filtered.slice(0, limit).map((r) => (
          <div className="aci-session" key={r.id}>
            {r.provider && brandIcon(r.provider) && <img src={brandIcon(r.provider)} alt="" width={20} height={20} />}
            <button className="aci-title" onClick={() => choose(r.id)}>
              <strong>{r.title}</strong>
              <small>
                {[r.agent, r.device, r.model, !r.online ? '离线' : r.running ? '进行中' : '', time(r.updatedAt)]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </button>
            {r.context && (
              <small title={r.cached || !r.online ? '上次观测的窗口占用' : '窗口占用'}>
                {(r.cached || !r.online) && '上次 '}
                {percent(r.context)}
              </small>
            )}
            <button className="aci-link" onClick={() => ctx.uiWorkspace.openSession(r.id)}>
              打开对话
            </button>
          </div>
        ))}
      </div>
      {!filtered.length && q.data && <small>没有匹配的 Agent 对话。</small>}
      {filtered.length > limit && (
        <button className="aci-link" onClick={() => change({ limit: limit + 30 })}>
          显示更多会话
        </button>
      )}
    </>
  );
}

function Insights({ ctx, sid, globalPage = false }) {
  const [pages, setPages] = useState([]);
  const [filters, setFilters] = useState({ filter: '', device: '', search: '', limit: 30, period: '7 天' });
  const [selected, setSelected] = useState(sid?.startsWith('agent-connect-') ? sid : '');
  const [section, setSection] = useState('summary'),
    [agent, setAgent] = useState(null);
  const back = agent
    ? () => {
        setAgent(null);
        setPages([]);
        setSection('fleet');
      }
    : () => {
        setSelected('');
        setSection('summary');
      };
  return (
    <section className={globalPage ? 'aci aci-global' : 'aci'} aria-label={insightTitle}>
      <div className="aci-body">
        {selected ? (
          <Detail
            key={JSON.stringify([selected, agent?.id, pages.length])}
            {...{ sid: selected, ctx, agent, section, setSection, back, pages, setPages }}
            inspect={(a) => {
              setAgent(a);
              setSection('summary');
            }}
          />
        ) : (
          <Overview ctx={ctx} choose={setSelected} filters={filters}
            change={patch => setFilters(previous => ({ ...previous, ...patch }))} />
        )}
      </div>
    </section>
  );
}

export function registerInsights(ctx) {
  const id = 'agent-connect.insights',
    kind = 'ac-context';
  const panel = ({ insightSession }) => <Insights ctx={ctx} key={insightSession} sid={insightSession} />;
  const inject = (insightSession) => ({ insightSession });
  const label = () => insightTitle;
  // A global launcher targets DSH's central panel, independent of the
  // selected conversation. Only mounting that panel requests the overview.
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: id }, () => <Insights ctx={ctx} globalPage />),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id, order: 20, label },
      ({ size }) => <IconDataOutlineRegular size={size} />),
  );
  ctx.slots.inject('conversation.view', () =>
    ctx.slots.register({ name: 'conversation.view', id, order: 34, label, inject }, panel),
  );
  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id,
      kind,
      multiple: false,
      priority: 'extension',
      title: label,
      guide: [
        {
          id,
          order: 34,
          title: label,
          description: () => '查看对话用量、轮次变化和多 Agent 协作',
          icon: IconDataOutlineRegular,
        },
      ],
    }),
  );
  ctx.slots.inject('sidebar.right.pane.tab', () =>
    ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id, inject }, panel),
  );
  ctx.effect(() =>
    ctx.commandUi.register({
      name: kind,
      label,
      available: (s) => s.sessionId?.startsWith('agent-connect-'),
      ui: { kind: 'action', run: () => ctx.sidebarRight.openTab(kind) },
    }),
  );
}

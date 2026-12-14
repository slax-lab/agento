import { registerBalance } from './balance.jsx';
import { rpc, useRequest, Status } from './requests.jsx';
import { registerStudio, ConnectionOptions, Trends } from './tools.jsx';
import { registerSidebar } from './sidebar.jsx';
import { brandIcon } from './brand.mjs';
import React, { useState } from 'react';
import {
  Button,
  IconLinkOutlineRegular,
  IconDataOutlineRegular,
  IconRefreshOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconChevronRightOutlineRegular,
  IconGlobeOutlineRegular,
  IconPlusOutlineRegular,
  Input,
  SegmentedControl,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives';

const names = {
  kimi: 'Kimi Code',
  codex: 'Codex',
  'codex-local': 'Codex',
  'kimi-local': 'Kimi Code',
  opencode: 'OpenCode',
  claude: 'Claude Code',
  qoder: 'Qoder',
  'qoder-web': 'Qoder',
  deepseek: 'DSH',
};
const btn = { variant: 'outline', size: 'sm' };
function PageHead({ title, action }) {
  return (
    <header className="ac-page-head">
      <h2>{title}</h2>
      {action}
    </header>
  );
}
function Refresh({ busy, onClick, label }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={onClick}
      icon={<IconRefreshOutlineRegular size={15} />}
    >
      刷新
    </Button>
  );
}
function Group({ title, action, children, list = false }) {
  return (
    <section className="ac-group">
      <div className="ac-group-head">
        <h3>{title}</h3>
        {action}
      </div>
      {list ? <div className="ac-card ac-list">{children}</div> : children}
    </section>
  );
}
function Line({ icon: Icon, image, title, detail, children }) {
  return (
    <div className="ac-line">
      {(image || Icon) && (
        <span className="ac-line-icon" aria-hidden="true">
          {image ? <img className="ac-line-mark" src={image} alt="" /> : <Icon size={16} />}
        </span>
      )}
      <div className="ac-main">
        <div className="ac-name">{title}</div>
        {detail && <div className="ac-muted">{detail}</div>}
      </div>
      {children}
    </div>
  );
}
function Indicator({ tone, children }) {
  return (
    <span className="ac-indicator" data-tone={tone}>
      {children}
    </span>
  );
}
const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
function Track({ percent }) {
  return (
    <div className="ac-track" aria-hidden="true">
      <span style={{ width: Math.min(100, Math.max(0, percent || 0)) + '%' }} />
    </div>
  );
}
function Fold({ title, count, children }) {
  return (
    <details className="ac-fold">
      <summary>
        <span className="ac-fold-label">
          <IconChevronRightOutlineRegular size={13} className="ac-fold-chevron" aria-hidden="true" />
          {title}
        </span>
        <span className="ac-count">{count}</span>
      </summary>
      <div className="ac-card ac-list">{children}</div>
    </details>
  );
}
function Usage() {
  const [period, setPeriod] = useState('全部');
  const u = useRequest('usage', { period }, (v) => v.refreshing && 2500);
  const d = u.data;
  const periods = ['今天', '7 天', '30 天', '全部'];
  return (
    <section className="ac-panel">
      <PageHead
        title="Token 用量"
        action={
          <Refresh
            label="刷新用量"
            busy={u.busy || d?.refreshing}
            onClick={() => u.load({ refresh: true })}
          />
        }
      />
      <div className="ac-controls">
        <SegmentedControl
          id="ac-token-period"
          label="统计周期"
          value={period}
          options={periods.map((value) => ({ value, label: value }))}
          onChange={setPeriod}
        />
      </div>
      <Status {...u} />
      {d && (
        <>
          <div className="ac-card ac-total">
            <div className="ac-muted">总用量</div>
            <div className="ac-total-value">
              <strong className="ac-num">{fmt(d.total)}</strong>
              <span className="ac-muted">Token</span>
            </div>
            <dl>
              {[
                ['输入', d.input],
                ['输出', d.output],
                ['缓存输入', d.cached],
              ].map(([label, n]) => (
                <div key={label}>
                  <dt className="ac-caption">{label}</dt>
                  <dd className="ac-num">{fmt(n)}</dd>
                </div>
              ))}
            </dl>
            {d.total > d.input + d.output && (
              <p className="ac-caption ac-note">部分来源只提供总量，其中 {fmt(d.total - d.input - d.output)} Token 未区分输入和输出。</p>
            )}
          </div>
          {d.agents.length > 0 ? (
            <Group title="按 Agent 统计">
              <div>
                {[...d.agents]
                  .sort((a, b) => b.total - a.total)
                  .map((a, i) => (
                    <div className="ac-rank" key={a.name + i}>
                      <div className="ac-meter-head">
                        <span>{a.name}</span>
                        <span className="ac-num">{fmt(a.total)}</span>
                      </div>
                      <Track percent={d.total ? (a.total / d.total) * 100 : 0} />
                    </div>
                  ))}
              </div>
            </Group>
          ) : (
            <p className="ac-empty">这个时间段还没有用量记录。</p>
          )}
          <Trends data={d} refresh={()=>u.load()}/>
          {d.notice && <p className="ac-caption ac-note">{d.notice}</p>}
          {d.refreshing && (
            <p className="ac-caption ac-note" role="status">
              正在同步远端摘要…
            </p>
          )}
        </>
      )}
    </section>
  );
}

const connectionTabs = [
  { value: 'devices', label: '设备' },
  { value: 'accounts', label: '账号' },
  { value: 'local', label: '本机 Agent' },
  { value: 'phone', label: '手机 App' },
  { value: 'access', label: '权限' },
];
function LaunchSettings({ id, enabled, close, refresh }) {
  const q = useRequest('tools', { action: 'localGet', id });
  const [full, setFull] = useState();
  const [replace, setReplace] = useState(false);
  const data = q.data;
  if (!data) return <Status {...q} />;
  const fullAccess = full ?? data.fullAccess;
  async function save(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const saved = await q.load({
      action: 'localSave', fullAccess, path: fields.get('path'), args: fields.get('args'),
      ...(replace && { env: fields.get('env') }),
    });
    if (saved) {
      close();
      await refresh();
    }
  }
  // parseLaunchArgs uses shell quoting, without running a shell.
  const args = data.args.map(v => /^[\w./:=+-]+$/.test(v) ? v : "'" + v.replaceAll("'", "'\\''") + "'").join(' ');
  return (
    <form className="ac-launch" aria-label={names[id] + ' 启动设置'} onSubmit={save}>
      <Line title="完全访问" detail={fullAccess
        ? '允许读写文件、执行命令和访问网络，自动批准工具请求。'
        : '遵循本机命令行工具的权限设置，需要批准时询问。'}>
        <Switch label={names[id] + ' 完全访问'} checked={fullAccess} disabled={q.busy} onChange={() => setFull(!fullAccess)} />
      </Line>
      <label>
        可执行文件
        <Input name="path" defaultValue={data.path} placeholder={data.detectedPath || '自动查找，或填写绝对路径'}
          autoComplete="off" spellCheck={false} disabled={q.busy} />
      </label>
      <label>
        附加启动参数
        <Input name="args" defaultValue={args} autoComplete="off" spellCheck={false}
          placeholder="留空使用默认参数" disabled={q.busy} />
      </label>
      <div className="ac-controls">
        <span>环境变量 <span className="ac-muted">{data.envNames.join('、') || '未设置'}</span></span>
        <Button type="button" size="sm" variant="ghost" disabled={q.busy} onClick={() => setReplace(!replace)}>
          {replace ? '保留原值' : '编辑'}
        </Button>
      </div>
      {replace && (
        <label>
          {data.envNames.length > 0 && <span className="ac-muted">保存后替换全部环境变量，留空将清除原值。</span>}
          <textarea name="env" aria-label="环境变量" placeholder="每行 KEY=VALUE" disabled={q.busy}
            autoComplete="off" spellCheck={false} rows={3} />
        </label>
      )}
      <Status {...q} />
      <div className="ac-actions">
        <Button type="button" size="sm" variant="ghost" disabled={q.busy} onClick={close}>取消</Button>
        <Button type="submit" size="sm" variant="primary" disabled={q.busy}>
          {q.busy ? '保存中…' : enabled ? '保存并重载' : '保存'}
        </Button>
      </div>
    </form>
  );
}

function LocalAgents({ connections: c }) {
  const [expanded, setExpanded] = useState('');
  const { local, installed, fullAccess } = c.data;
  return (
    <div className="ac-card ac-list ac-local-list" role="group" aria-label="本机 Agent">
      {Object.entries(local).map(([id, enabled]) => {
        const open = expanded === id;
        const detail = installed?.[id] === false ? '未找到命令行工具'
          : id === 'kimi-local' ? '沿用本机 Kimi Code 的账号和模型' : '已检测到本机命令行工具';
        return (
          <section key={id}>
            <Line image={brandIcon(id)} title={names[id]}
              detail={detail + ' · ' + (fullAccess?.[id] === false ? '遵循本机权限' : '完全访问')}>
              <Button variant="ghost" size="sm" aria-expanded={open} disabled={c.busy}
                onClick={() => setExpanded(open ? '' : id)}>
                启动设置
              </Button>
              <Switch label={names[id]} checked={enabled} disabled={c.busy || open}
                onChange={() => c.load({ action: 'local', provider: id, enabled: !enabled })} />
            </Line>
            {open && <LaunchSettings id={id} enabled={enabled} close={() => setExpanded('')} refresh={c.load} />}
          </section>
        );
      })}
      {!Object.keys(local).length && <p className="ac-empty">本机尚未发现可用的 Agent。</p>}
    </div>
  );
}

function Connections() {
  const [tab, setTab] = useState('devices'),
    [adding, setAdding] = useState(false),
    [method, setMethod] = useState('pair');
  const c = useRequest('connections', {}, (v) =>
    v.login && !v.login.complete && !v.login.error ? 2500 : tab === 'devices' ? 15000 : 0,
  );
  const [accountId, setAccountId] = useState('');
  const codexAccounts = c.data?.codexAccounts || [];
  const account = codexAccounts.find((a) => a.id === accountId) || (!accountId && codexAccounts.length === 1 ? codexAccounts[0] : undefined);
  const authorizing = c.data?.login && !c.data.login.complete && !c.data.login.error;
  const [code, setCode] = useState(''),
    [url, setURL] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    const value = (method === 'pair' ? code : url).trim();
    if (!value || c.busy || (method === 'pair' && !account?.authorized)) return;
    if (await c.load({ action: method, code: value, accountId: method === 'pair' ? account.id : undefined })) {
      if (method === 'pair') setCode('');
      else setURL('');
      setAdding(false);
    }
  };
  const data = c.data,
    devices = data?.devices || [];
  // Local Agents that are switched off live in the "本机 Agent" tab, not in the device list.
  const local = data?.local || {},
    seen = new Set();
  const listed = devices.filter((d) => {
    if (d.local && local[d.provider] === false) return false;
    const key = d.id || [d.provider, d.name, d.access, d.status].join('\n');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const ready = listed.filter((d) => d.access === 'ready' && d.status === 'online');
  const offline = listed.filter((d) => d.access === 'ready' && d.status === 'offline');
  const discovered = listed.filter((d) => d.access !== 'ready' || !['online', 'offline'].includes(d.status));
  const deviceRows = (items) =>
    items.map((d, i) => {
      const online = d.access === 'ready' && d.status === 'online';
      const status =
        d.access === 'pairing-required'
          ? '待配对'
          : d.access !== 'ready' || d.status === 'unknown'
            ? '待核验'
            : online
              ? '在线'
              : '离线';
      return (
        <Line
          key={d.id || d.provider + '-' + d.name + '-' + i}
          icon={d.local ? IconAgentPresetOutlineRegular : IconGlobeOutlineRegular}
          image={brandIcon(d.provider)}
          title={d.name}
          detail={(names[d.provider] || d.provider) + ' · ' + (d.local ? '本机' : '远程')}
        >
          <Indicator tone={online ? 'on' : d.access !== 'ready' ? 'wait' : ''}>{status}</Indicator>
        </Line>
      );
    });
  return (
    <section className="ac-panel">
      <PageHead
        title="Agent 连接"
        action={tab === 'devices' && <Refresh label="刷新设备" busy={c.busy} onClick={() => c.load({ action: 'refresh' })} />}
      />
      <div className="ac-controls">
        <SegmentedControl
          id="ac-connections-tab"
          label="连接类型"
          value={tab}
          options={connectionTabs}
          onChange={setTab}
        />
      </div>
      {['phone', 'access'].includes(tab) ? <ConnectionOptions key={tab} page={tab} /> : <Status {...c} />}
      {['devices', 'accounts'].includes(tab) && data?.login && !data.login.complete && (
        <div className="ac-actions" role="status">
          <span className="ac-muted">
            {data.login.error || '请在授权页完成登录 ' + (data.login.code || '')}
            {data.login.provider === 'codex' && !data.login.error && (
              <span className="ac-auth-hint">使用其他账号时，可在无痕窗口打开 https://auth.openai.com/codex/device 并输入上方验证码。</span>
            )}
          </span>
          <Button variant="ghost" size="sm" onClick={() => c.load({ action: 'cancelLogin' })}>
            取消授权
          </Button>
        </div>
      )}
      {data && tab === 'devices' && (
        <>
          <Group
            title="已配对设备"
            action={
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={adding}
                icon={<IconPlusOutlineRegular size={14} />}
                onClick={() => setAdding(!adding)}
              >
                接入设备
              </Button>
            }
          >
            {adding && (
              <form className="ac-card ac-form" onSubmit={submit}>
                <div className="ac-controls">
                  <SegmentedControl
                    id="ac-connection-method"
                    label="接入方式"
                    value={method}
                    options={[
                      { value: 'pair', label: 'Codex 配对' },
                      { value: 'remote', label: 'DSH 登录链接' },
                    ]}
                    onChange={setMethod}
                  />
                </div>
                {method === 'pair' && (
                  codexAccounts.length ? (
                    <label className="ac-account-choice">
                      Codex 账号
                      <select
                        value={account?.id || ''}
                        disabled={c.busy}
                        onChange={(e) => { setCode(''); setAccountId(e.target.value); }}
                      >
                        <option value="" disabled>选择要配对的账号</option>
                        {codexAccounts.map((a) => (
                          <option key={a.id} value={a.id}>{[a.label, a.email].filter(Boolean).join(' · ')}</option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <div className="ac-controls">
                      <span className="ac-muted">请先添加 Codex 账号。</span>
                      <Button type="button" {...btn} onClick={() => setTab('accounts')}>前往账号</Button>
                    </div>
                  )
                )}
                {method === 'pair' && account && !account.authorized && (
                  <div className="ac-controls">
                    <span className="ac-muted">首次配对前，请用此账号验证控制端。</span>
                    <Button type="button" {...btn} disabled={c.busy || authorizing}
                      onClick={() => c.load({ action: 'verify', accountId: account.id })}>验证控制端</Button>
                  </div>
                )}
                {(method !== 'pair' || account?.authorized) && (
                  <div className="ac-form-line">
                    <Input
                      key={method}
                      autoFocus
                      aria-label={method === 'pair' ? 'Codex 配对码' : 'DSH 登录链接'}
                      placeholder={method === 'pair' ? '输入这台设备的配对码或链接' : '粘贴 DSH 登录链接'}
                      type={method === 'pair' ? 'text' : 'password'}
                      autoComplete="off"
                      value={method === 'pair' ? code : url}
                      onChange={(e) => (method === 'pair' ? setCode : setURL)(e.target.value)}
                    />
                    <Button type="submit" variant="primary" size="sm"
                      disabled={c.busy || !(method === 'pair' ? code : url).trim()}>
                      {method === 'pair' ? '配对设备' : '接入 DSH'}
                    </Button>
                  </div>
                )}
              </form>
            )}
            <div className="ac-card ac-list">
              {ready.length ? (
                deviceRows(ready)
              ) : (
                <p className="ac-empty">{listed.some(d => d.status === 'unknown') ? '正在核实设备状态' : offline.length ? '已配对的设备都不在线' : '暂无已配对设备'}</p>
              )}
            </div>
          </Group>
          {offline.length > 0 && (
            <Fold title="离线设备" count={offline.length}>
              {deviceRows(offline)}
            </Fold>
          )}
          {discovered.length > 0 && (
            <Fold title="待配对或核验的设备" count={discovered.length}>
              {deviceRows(discovered)}
            </Fold>
          )}
        </>
      )}
      {data && tab === 'accounts' && (
        <>
          <Group
            title="Codex 账号"
            action={
              <Button variant="ghost" size="sm" icon={<IconPlusOutlineRegular size={14} />}
                disabled={c.busy || authorizing} onClick={() => c.load({ action: 'login', provider: 'codex' })}>
                添加账号
              </Button>
            }
            list
          >
            {codexAccounts.map((a) => (
              <Line key={a.id} image={brandIcon('codex')} title={a.email || 'Codex · ' + a.label}
                detail={[a.email && a.label, a.error || (a.authorized ? '控制端已验证' : '待验证控制端')].filter(Boolean).join(' · ')}>
                <Button variant="ghost" size="sm" disabled={c.busy || authorizing}
                  onClick={() => c.load({ action: 'login', provider: 'codex', accountId: a.id })}>
                  重新授权
                </Button>
                {a.authorized ? (
                  <Button {...btn} disabled={c.busy || authorizing} onClick={() => {
                    setAccountId(a.id);
                    setCode('');
                    setMethod('pair');
                    setAdding(true);
                    setTab('devices');
                  }}>配对设备</Button>
                ) : (
                  <Button {...btn} disabled={c.busy || authorizing}
                    onClick={() => c.load({ action: 'verify', accountId: a.id })}>验证控制端</Button>
                )}
              </Line>
            ))}
            <Line title="使用本机账号" detail="导入这台 Mac 上已登录的 Codex 账号，保留其他账号。">
              <Button {...btn} disabled={c.busy || authorizing} onClick={() => c.load({ action: 'desktopLogin' })}>
                导入
              </Button>
            </Line>
          </Group>
          <Group title="其他 Agent" list>
            {['kimi', 'qoder-web'].map((id) => {
              const connected = data.accounts.find((a) => a.id === id)?.connected;
              return (
                <Line key={id} image={brandIcon(id)} title={names[id]}>
                  <Indicator tone={connected ? 'on' : ''}>{connected ? '已连接' : '待登录'}</Indicator>
                  <Button
                    {...btn}
                    disabled={c.busy || authorizing}
                    onClick={() => c.load({ action: 'login', provider: id })}
                  >
                    {connected ? '重新授权' : '授权登录'}
                  </Button>
                </Line>
              );
            })}
          </Group>
        </>
      )}
      {data && tab === 'local' && <LocalAgents connections={c} />}
    </section>
  );
}
export function registerDesktopSettings(ctx, storeFactory, extend) {
  ctx.effect(() => {
    let timer;
    const online = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void rpc('connections', { action:'refresh' }).catch(() => {}), 1000);
    };
    window.addEventListener('online',online);
    return () => { clearTimeout(timer); window.removeEventListener('online',online); };
  });
  registerStudio(ctx);
  registerBalance(ctx, names);
  const refreshSidebar = registerSidebar(ctx, extend, rpc, storeFactory);
  const pages = [
    ['connections', 'Agent 连接', Connections, IconLinkOutlineRegular],
    ['usage', 'Token 用量', Usage, IconDataOutlineRegular],
  ];
  for (const [index, [id, label, Page, Icon]] of pages.entries()) {
    ctx.slots.inject('settings.section.icon', () =>
      ctx.slots.register({ name: 'settings.section.icon', id: 'agent-connect-' + id }, ({ size }) => (
        <Icon size={size} />
      )),
    );
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'agent-connect-' + id,
          label: () => label,
          order: 35 + index,
        },
        Page,
      ),
    );
  }
  return refreshSidebar;
}

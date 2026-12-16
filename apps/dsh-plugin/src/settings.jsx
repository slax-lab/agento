import { agentNames as names } from '@agento/core/mentions';
import { agentConnections, remoteName } from './remote-connections.mjs';
import { services } from './services.mjs';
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
  IconChevronRightOutlineRegular,
  IconGlobeOutlineRegular,
  IconPlusOutlineRegular,
  Input,
  SegmentedControl,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives';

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
function Group({ title, children }) {
  return (
    <section className="ac-group">
      <div className="ac-group-head">
        <h3>{title}</h3>
      </div>
      {children}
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
  { value: 'remote', label: '远程 Agent' },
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

function DeviceRows({ devices, pair, disabled }) {
  return devices.map(d => {
    const pending = d.access === 'pairing-required';
    const ready = d.access === 'ready' && !d.reconnecting;
    const online = ready && d.status === 'online';
    const text = pending ? '待配对' : d.reconnecting ? '重连中' : online ? '在线' :
      ready && d.status === 'offline' ? '离线' : '待核验';
    return (
      <Line key={d.id} icon={IconGlobeOutlineRegular} title={d.name}>
        {pending && pair ?
          <Button {...btn} disabled={disabled} onClick={() => pair(d)}>配对</Button> :
          <Indicator tone={online ? 'on' : !ready ? 'wait' : ''}>{text}</Indicator>}
      </Line>
    );
  });
}

function LinkForm({ accountId, device, connections: c, close }) {
  const pairing = !!accountId;
  const label = pairing ? 'Codex 配对码' : 'DSH 登录链接';
  const [value, setValue] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (!value.trim() || c.busy) return;
    const request = pairing ? { action: 'pair', accountId, deviceId: device?.id } : { action: 'remote' };
    if (await c.load({ ...request, code: value.trim() })) close();
  }
  return (
    <form className="ac-stack" aria-label={label} onSubmit={submit}>
      {device && <div className="ac-muted">正在配对 {device.name}</div>}
      <div className="ac-form-line">
        <Input autoFocus aria-label={label} autoComplete="off" spellCheck={false} disabled={c.busy}
          placeholder={pairing ? '输入 8 位配对码或粘贴配对链接' : '粘贴 DSH 登录链接'}
          type={pairing ? 'text' : 'password'} value={value} onChange={e => setValue(e.target.value)} />
        <Button type="button" variant="ghost" size="sm" disabled={c.busy} onClick={close}>取消</Button>
        <Button type="submit" variant="primary" size="sm" disabled={c.busy || !value.trim()}>
          {pairing ? '确认配对' : '连接'}
        </Button>
      </div>
    </form>
  );
}

function CodexConnections({ connections: c, hosts, disabled }) {
  const [pairing, setPairing] = useState();
  const accounts = c.data.codexAccounts || [];
  const login = accountId => c.load({ action: 'login', provider: 'codex', accountId });
  return (
    <>
      {accounts.map(a => {
        const active = pairing?.accountId === a.id && a.authorized;
        const pair = device => setPairing({ accountId: a.id, device });
        const devices = hosts.filter(d => d.accountId === a.id);
        const details = [accounts.length > 1 && a.email && a.label, a.error || (!a.authorized && '首次配对前请先验证控制端')];
        return (
          <section className="ac-account" key={a.id}>
            <Line title={a.email || a.label} detail={details.filter(Boolean).join(' · ')}>
              <div className="ac-actions">
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => login(a.id)}>重新授权</Button>
                {a.authorized ?
                  <Button {...btn} disabled={disabled} onClick={() => pair()}>配对设备</Button> :
                  <Button {...btn} disabled={disabled} onClick={() => c.load({ action: 'verify', accountId: a.id })}>验证控制端</Button>}
              </div>
            </Line>
            {active && <LinkForm key={pairing.device?.id || 'new'} accountId={a.id} device={pairing.device}
              connections={c} close={() => setPairing(undefined)} />}
            <DeviceRows devices={devices} pair={a.authorized ? pair : undefined} disabled={disabled} />
          </section>
        );
      })}
      <DeviceRows devices={hosts.filter(d => !accounts.some(a => a.id === d.accountId))} />
      <div className="ac-actions">
        <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={14} />}
          disabled={disabled} onClick={() => login()}>添加账号</Button>
        <Button size="sm" variant="ghost" disabled={disabled}
          onClick={() => c.load({ action: 'desktopLogin' })}>导入本机账号</Button>
      </div>
    </>
  );
}

function ServiceConnections({ agent, query: q, refresh }) {
  const { id, entries } = agent;
  const [adding, setAdding] = useState(!entries.length);
  const [kind, choose] = useState(id === 'workbuddy' ? 'workbuddy-pc' : id);
  const [removing, remove] = useState('');
  const preset = services[kind];
  async function change(input) {
    if (await q.load(input)) {
      setAdding(false);
      remove('');
      await refresh();
    }
  }
  return (
    <>
      {entries.map(s => (
        <Line key={s.id} title={s.name} detail={s.error || (s.name !== s.destination && s.destination)}>
          {s.error ? <Button {...btn} disabled={q.busy} onClick={() => change({ op: 'retry', id: s.id })}>重试</Button> :
            s.device && <Indicator tone={s.device.status === 'online' && !s.device.reconnecting ? 'on' : ''}>
              {s.device.reconnecting ? '重连中' : s.device.status === 'online' ? '在线' : '离线'}
            </Indicator>}
          {removing === s.id && <Button variant="ghost" size="sm" onClick={() => remove('')}>取消</Button>}
          <Button variant="ghost" size="sm" disabled={q.busy}
            onClick={() => removing === s.id ? change({ op: 'remove', id: s.id }) : remove(s.id)}>
            {removing === s.id ? '确认断开' : '断开'}
          </Button>
        </Line>
      ))}
      {!adding ? <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={14} />}
        disabled={q.busy} onClick={() => setAdding(true)}>添加连接</Button> :
        <form className="ac-launch ac-service" aria-label={'连接 ' + remoteName(id)} onSubmit={e => {
          e.preventDefault();
          void change({ ...Object.fromEntries(new FormData(e.currentTarget)), op: 'add', kind });
        }}>
          {id === 'workbuddy' &&
            <SegmentedControl id="ac-workbuddy" label="WorkBuddy 连接方式" value={kind} onChange={choose}
              options={[{ value: 'workbuddy-pc', label: '电脑助手' }, { value: 'workbuddy', label: '云端任务' }]} />}
          <div className="ac-muted">{preset.fixed ?
            (kind === 'workbuddy-pc' ? '继续使用这个账号下的电脑助手对话。' : '查看已有云端任务，或为新对话创建独立任务。')
            : preset.name + ' · 本机可用回环地址，远程请使用 ' + (preset.url.startsWith('ws:') ? 'WSS' : 'HTTPS') + '。'}</div>
          {!preset.fixed && <label>服务地址<Input name="url" required defaultValue={preset.url} autoComplete="off" spellCheck={false} /></label>}
          {kind === 'ahp' && <label>Provider<Input name="provider" placeholder="多个 Agent 时填写提供方 ID" /></label>}
          <label>{kind === 'opencode-server' ? '服务密码' : preset.fixed ? 'OAuth 访问令牌' : '访问令牌'}
            <Input key={'secret-' + kind} name="token" type="password" required={!!preset.fixed}
              autoComplete="new-password" placeholder={preset.fixed ? '仅填写 access_token' : '按服务端的认证设置填写'} />
          </label>
          <label>连接名称<Input key={'name-' + kind} name="name" autoComplete="off" placeholder="选填，用于区分设备或账号" maxLength={80} /></label>
          <div className="ac-actions">
            {!!entries.length && <Button type="button" variant="ghost" size="sm" disabled={q.busy} onClick={() => setAdding(false)}>取消</Button>}
            <Button type="submit" variant="primary" size="sm" disabled={q.busy}>保存并连接</Button>
          </div>
        </form>}
      <Status {...q} />
    </>
  );
}

function RemoteAgents({ connections: c }) {
  const q = useRequest('tools', { action: 'endpoints' }, rows => rows.length ? 15000 : 0);
  const login = c.data.login;
  const pending = login && !login.complete;
  const [expanded, setExpanded] = useState(pending ? login.provider : '');
  const disabled = c.busy || (pending && !login.error);
  return (
    <>
      {pending && (
        <div className="ac-actions" role="status">
          <span className="ac-muted">
            {login.error || '请在授权页完成 ' + remoteName(login.provider) + ' 登录 ' + (login.code || '')}
            {login.provider === 'codex' && !login.error && (
              <span className="ac-auth-hint">切换账号时，可在无痕窗口打开 https://auth.openai.com/codex/device 并输入上方验证码。</span>
            )}
          </span>
          <Button variant="ghost" size="sm" onClick={() => c.load({ action: 'cancelLogin' })}>
            {login.error ? '关闭' : '取消授权'}
          </Button>
        </div>
      )}
      {!services[expanded] && q.error && <Status {...q} />}
      <div className="ac-card ac-list ac-remotes" role="group" aria-label="远程 Agent 列表">
        {agentConnections(c.data, q.data).map(agent => {
          const { id, account, hosts, tone, status } = agent;
          const open = id === expanded;
          return (
            <section key={id}>
              <button className="ac-remote-summary" type="button" aria-expanded={open} aria-controls={open ? 'ac-details-' + id : undefined}
                disabled={q.busy && !!q.data} onClick={() => setExpanded(open ? '' : id)}>
                <img width="22" height="22" src={brandIcon(id)} alt="" />
                <span className="ac-main">{remoteName(id)}</span>
                {status && <Indicator tone={tone}>{status}</Indicator>}
                <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
              </button>
              {open && <div className="ac-remote-details" id={'ac-details-' + id}>
                {id === 'codex' && <CodexConnections connections={c} hosts={hosts} disabled={disabled} />}
                {id === 'kimi' && <>
                  <DeviceRows devices={hosts} />
                  <Button {...btn} disabled={disabled} onClick={() => c.load({ action: 'login', provider: 'kimi' })}>
                    {account?.connected ? '重新授权' : '授权登录'}
                  </Button>
                </>}
                {id === 'deepseek' && <>
                  <DeviceRows devices={hosts} />
                  <LinkForm connections={c} close={() => setExpanded('')} />
                </>}
                {account?.error && <p className="ac-alert" role="alert">{account.error}</p>}
                {services[id] && (q.data ?
                  <ServiceConnections agent={agent} query={q} refresh={c.load} /> : <Status {...q} />)}
              </div>}
            </section>
          );
        })}
      </div>
    </>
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
  const [tab, setTab] = useState('remote');
  const c = useRequest('connections', {}, (v) =>
    v.login && !v.login.complete && !v.login.error ? 2500 : tab === 'remote' ? 15000 : 0,
  );
  return (
    <section className="ac-panel">
      <PageHead title="Agent 连接" action={tab === 'remote' &&
        <Refresh label="刷新设备" busy={c.busy} onClick={() => c.load({ action: 'refresh' })} />} />
      <div className="ac-controls ac-connection-tabs">
        <SegmentedControl id="ac-connections-tab" label="连接类型" value={tab} options={connectionTabs} onChange={setTab} />
      </div>
      {['phone', 'access'].includes(tab) ? <ConnectionOptions key={tab} page={tab} /> : <Status {...c} />}
      {c.data && tab === 'remote' && <RemoteAgents connections={c} />}
      {c.data && tab === 'local' && <LocalAgents connections={c} />}
    </section>
  );
}
export function registerDesktopSettings(ctx, storeFactory, extend, rewindState, lead) {
  ctx.effect(() => {
    let timer;
    const online = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void rpc('connections', { action:'refresh' }).catch(() => {}), 1000);
    };
    window.addEventListener('online',online);
    return () => { clearTimeout(timer); window.removeEventListener('online',online); };
  });
  registerStudio(ctx, rewindState, lead);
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

import { sections, enabled, featureScope } from './enhancements.mjs';
import { agentNames as names } from '@agento/core/mentions';
import { DeviceRow } from './device-pairing.jsx';
import { RemoveDevice } from './device-removal.jsx';
import { agentConnections, remoteName } from './remote-connections.mjs';
import { localAgentIDs, usesNativeCLI } from '@agento/core/local-launch';
import { registerBalance } from './balance.jsx';
import { rpc, useRequest, Status } from './requests.jsx';
import { registerStudio, ConnectionOptions, Trends } from './tools.jsx';
import { registerSidebar } from './sidebar.jsx';
import { brandIcon } from './brand.mjs';
import React, { useState, useSyncExternalStore } from 'react';
import {
  Button,
  IconLinkOutlineRegular,
  IconSlidersTwoOutlineRegular,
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
  { value: 'phone', label: '设备配对' },
  { value: 'access', label: '权限' },
];
function LaunchSettings({ id, enabled, close, refresh }) {
  const q = useRequest('tools', { action: 'localGet', id });
  const [full, setFull] = useState();
  const [replace, setReplace] = useState(false);
  const data = q.data;
  if (!data) return <Status {...q} />;
  const fullAccess = full ?? data.fullAccess;
  const nativeCLI = usesNativeCLI(id);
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
      {id !== 'kimi-local' && !nativeCLI && <Line title="完全访问"
        detail={fullAccess
          ? '允许读写文件、执行命令和访问网络，自动批准工具请求。'
          : '遵循本机命令行工具的权限设置，需要批准时询问。'}>
        <Switch label={names[id] + ' 完全访问'} checked={fullAccess} disabled={q.busy} onChange={() => setFull(!fullAccess)} />
      </Line>}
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

function KimiPredictionStatus({ deviceId }) {
  const q = useRequest('connections', { action:'kimiPredictionStatus', deviceId });
  if (q.error) return <Line title="输入建议" detail={q.error}><Refresh busy={q.busy} label="重新检查输入建议" onClick={() => q.load()} /></Line>;
  if (!q.data || q.data === 'unknown') return null;
  const checked = q.data === 'enabled' || q.data.endsWith('-on');
  const detail = q.data.startsWith('env-') ? '由主机环境变量 KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION 控制。' :
    q.data.startsWith('fixed-') ? '主机没有提供可修改的预测配置。' :
    '影响这台主机同一配置下的所有 Kimi Code 会话。只想停用本插件的请求，请在「Agento 增强」中关闭。';
  return <Line title="主机输入预测" detail={detail}>
    <Switch label="Kimi Code 主机输入预测" checked={checked}
      disabled={q.busy || q.data.includes('-')} onChange={() => q.load({enable: !checked})} />
  </Line>;
}

function DeviceRows({ devices, pair, disabled, connections }) {
  const [selected, select] = useState(null);
  return <>
    {devices.map(d => {
      const pending = d.access === 'pairing-required';
      const ready = d.access === 'ready' && !d.reconnecting;
      const online = ready && d.status === 'online';
      const text = pending ? '待配对' : d.reconnecting ? '重连中' : online ? '在线' :
        d.status === 'offline' ? '离线' : '待核验';
      return (
        <React.Fragment key={d.id}>
        <Line icon={IconGlobeOutlineRegular} title={d.name}>
          {pending && pair ?
            <Button {...btn} disabled={disabled} onClick={() => pair(d)}>配对</Button> :
            <Indicator tone={online ? 'on' : !ready ? 'wait' : ''}>{text}</Indicator>}
          {!d.local &&
            <Button size="sm" variant="ghost" disabled={disabled || connections.busy} onClick={() => select(d)}>移除</Button>}
        </Line>
        {online && d.provider === 'kimi' && <KimiPredictionStatus deviceId={d.id} />}
        </React.Fragment>
      );
    })}
    {selected && <RemoveDevice device={selected} close={() => select(null)} refresh={connections.load} />}
  </>;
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
            <DeviceRows connections={c} devices={devices} pair={a.authorized ? pair : undefined} disabled={disabled} />
          </section>
        );
      })}
      <DeviceRows connections={c} devices={hosts.filter(d => !accounts.some(a => a.id === d.accountId))} />
      <div className="ac-actions">
        <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={14} />}
          disabled={disabled} onClick={() => login()}>添加账号</Button>
        <Button size="sm" variant="ghost" disabled={disabled}
          onClick={() => c.load({ action: 'desktopLogin' })}>导入本机账号</Button>
      </div>
    </>
  );
}

const cloudForms = {
  'opencode-web': ['https://… · OpenCode Server', '服务密码'],
  openclaw: ['wss://… · OpenClaw Gateway', 'Gateway Token'],
  'hermes-web': ['https://… · Hermes API Server', 'API Server Key'],
};

function CloudForm({ id, connected, connections: c, close }) {
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [auth, setAuth] = useState('webapp');
  const [approvals,setApprovals]=useState(false);
  const [admin,setAdmin]=useState(false);
  const webapp = id === 'hermes-web' && auth === 'webapp';
  const [address, credential] = webapp ? ['https://… · Hermes Webapp', 'Webapp 密码'] : cloudForms[id];
  const disabled = c.busy || (webapp ? !username.trim() || !token : !token.trim()) || (!!address && !url.trim());
  const [editing, setEditing] = useState(false);
  const maskQuery = id === 'openclaw' && !editing && url.includes('?');
  const submit = async event => {
    event.preventDefault();
    if (disabled) return;
    if (await c.load({ action: 'cloud', provider: id, url: url.trim(), username, token, ...(id==='openclaw' && {approvals,admin}), ...(webapp && { hermesAuth: auth }) })) close();
  };
  return <form className="ac-stack" onSubmit={submit}>
    {id === 'hermes-web' && <SegmentedControl id="ac-hermes-auth" label="连接方式" value={auth}
      options={[{value:'webapp', label:'Webapp 账号密码'}, {value:'api', label:'API Key'}]}
      onChange={mode => { if (mode !== auth) { setToken(''); setUsername(''); setUrl(''); setAuth(mode); } }} />}
    {address && <Input aria-label={address} placeholder={address} autoComplete="off" spellCheck={false}
      onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
      value={maskQuery ? url.slice(0, url.indexOf('?')) + '?••••' : url} onChange={e => setUrl(e.target.value)} />}
    {id==='openclaw'&&<Line title="接收执行审批" detail="需要网关授予 operator.approvals，首次启用可能需要重新配对。"><Switch label="接收执行审批" checked={approvals} onChange={()=>setApprovals(!approvals)} /></Line>}
    {id === 'openclaw' && <Line title="申请网关管理权限" detail="撤回消息和压缩上下文需要 operator.admin。此权限还允许管理整个网关，开启后可能需要重新配对。">
      <Switch label="申请网关管理权限" checked={admin} onChange={() => setAdmin(!admin)} />
    </Line>}
    {id === 'openclaw' && <small>支持带参数的转发地址，如 wss://gateway.example.com/ws?route=main。网关令牌单独填写。本机可用 ws://127.0.0.1:18789。</small>}
    {webapp && <>
      <small>填写 Hermes Webapp 根地址，使用网页登录的用户名和密码。仅支持已启用密码登录的服务。</small>
      <Input placeholder="Webapp 用户名" aria-label="Webapp 用户名" autoComplete="username"
        spellCheck={false} value={username} onChange={e => setUsername(e.target.value)} />
    </>}
    {id === 'opencode-web' && <Input placeholder="用户名（默认 opencode）" aria-label="OpenCode 用户名"
      value={username} onChange={e => setUsername(e.target.value)} />}
    <Input placeholder={credential} aria-label={credential} autoComplete="off" spellCheck={false}
      type="password" value={token} onChange={e => setToken(e.target.value)} />
    <div className="ac-actions">
      {connected && <Button {...btn} type="button" disabled={c.busy} onClick={async () => {
        if (!confirm) return setConfirm(true);
        if (await c.load({action:'cloud',provider:id,disconnect:true})) close();
      }}>{confirm ? '确认断开并移除凭据' : '断开'}</Button>}
      <Button type="submit" variant="primary" size="sm" disabled={disabled}>
        {connected ? '验证并替换连接' : '验证并连接'}
      </Button>
    </div>
  </form>;
}

function PairedComputers({ connections: c, manage }) {
  const [selected, select] = useState(null);
  const { incoming = [], outgoing = [] } = c.data.computers || {};
  if (!incoming.length && !outgoing.length) return null;
  return <>
    {!!incoming.length && <section className="ac-group">
      <h3>已接入的电脑</h3>
      <div className="ac-card ac-list">
        {incoming.map(d => <DeviceRow key={d.id} device={d} action="断开电脑" confirm={false}
          remove={() => select({ id:d.id, provider:'relay', name:d.label })} />)}
      </div>
    </section>}
    {!!outgoing.length && <section className="ac-group">
      <h3>可访问本机的电脑</h3>
      <div className="ac-card ac-list">
        {outgoing.map(d => <DeviceRow key={d.id} device={d} edit={manage} />)}
      </div>
    </section>}
    {selected && <RemoveDevice device={selected} close={() => select(null)} refresh={c.load} />}
  </>;
}

function RemoteAgents({ connections: c, manage }) {
  const login = c.data.login;
  const pending = login && !login.complete;
  const [expanded, setExpanded] = useState(pending ? login.provider : '');
  const disabled = c.busy || (pending && !login.error);
  return (
    <>
      <PairedComputers connections={c} manage={manage} />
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
      <div className="ac-card ac-list ac-remotes" role="group" aria-label="远程 Agent 列表">
        {agentConnections(c.data).map(agent => {
          const { id, account, hosts, tone, status } = agent;
          const open = id === expanded;
          return (
            <section key={id}>
              <button className="ac-remote-summary" type="button" aria-expanded={open} aria-controls={open ? 'ac-details-' + id : undefined}
                onClick={() => setExpanded(open ? '' : id)}>
                <img width="22" height="22" src={brandIcon(id)} alt="" />
                <span className="ac-main">{remoteName(id)}</span>
                {status && <Indicator tone={tone}>{status}</Indicator>}
                <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
              </button>
              {open && <div className="ac-remote-details" id={'ac-details-' + id}>
                {id === 'codex' && <CodexConnections connections={c} hosts={hosts} disabled={disabled} />}
                {id === 'kimi' && <>
                  <DeviceRows connections={c} devices={hosts} />
                  <Button {...btn} disabled={disabled} onClick={() => c.load({ action: 'login', provider: 'kimi' })}>
                    {account?.connected ? '重新授权' : '授权登录'}
                  </Button>
                </>}
                {cloudForms[id] && <>
                  <DeviceRows connections={c} devices={hosts} />
                  <CloudForm id={id} connected={account?.connected} connections={c} close={() => setExpanded('')} />
                </>}
                {id === 'deepseek' && <>
                  <DeviceRows connections={c} devices={hosts} />
                  <LinkForm connections={c} close={() => setExpanded('')} />
                </>}
                {account?.error && <p className="ac-alert" role="alert">{account.error}</p>}
              </div>}
            </section>
          );
        })}
      </div>
      {c.data.removedDevices?.length > 0 && <details className="ac-removed">
        <summary className="ac-muted">已移除的设备（{c.data.removedDevices.length}）</summary>
        <div className="ac-card ac-list">
          {c.data.removedDevices.map(d => {
            const account = c.data.codexAccounts?.find(a => a.id === d.accountId);
            return <Line key={d.id} title={d.name} image={brandIcon(d.provider)}
              detail={[remoteName(d.provider), account?.email || account?.label].filter(Boolean).join(' · ')}>
              <Button size="sm" variant="ghost" disabled={disabled}
                onClick={() => c.load({ action: 'restoreDevice', deviceId: d.id, confirm: d.id })}>恢复显示</Button>
            </Line>;
          })}
        </div>
      </details>}
    </>
  );
}

const localCommands = {
  'codex-local': 'codex', 'kimi-local': 'kimi web', claude: 'claude',
  opencode: 'opencode serve', 'hermes-local': 'hermes · TUI Gateway',
};

function LocalAgents({ connections: c }) {
  const [expanded, setExpanded] = useState('');
  const [all, setAll] = useState(false);
  const { local, installed, fullAccess } = c.data;
  const ids = localAgentIDs.filter(id => Object.hasOwn(local, id));
  const missing = ids.filter(id => installed?.[id] === false && !local[id]);
  const visible = all ? ids : ids.filter(id => !missing.includes(id) || expanded === id);
  return (
    <div className="ac-stack">
      {!!visible.length && <div className="ac-card ac-list ac-local-list" role="group" aria-label="本机 Agent">
        {visible.map(id => {
          const enabled = local[id], open = expanded === id, found = installed?.[id] !== false;
          const host = c.data.devices.find(d => d.provider === id && d.local);
          const state = !found ? '未检测到' : !enabled ? '已安装' :
            host?.reconnecting ? '重连中' : host?.status === 'online' ? '已连接' :
            host?.status === 'offline' ? '离线' : '已启用';
          const access = fullAccess?.[id] && !usesNativeCLI(id) ? '完全访问' : '';
          return (
            <section key={id}>
              <Line image={brandIcon(id)} title={names[id]}
                detail={[state, localCommands[id], enabled && access].filter(Boolean).join(' · ')}>
                <Button variant="ghost" size="sm" aria-expanded={open} disabled={c.busy}
                  onClick={() => setExpanded(open ? '' : id)}>
                  {found ? '启动设置' : '指定路径'}
                </Button>
                <Switch label={names[id]} checked={enabled} disabled={c.busy || open || (!found && !enabled)}
                  onChange={() => c.load({ action: 'local', provider: id, enabled: !enabled })} />
              </Line>
              {open && id === 'kimi-local' && enabled && host?.status === 'online' && !host.reconnecting &&
                <KimiPredictionStatus deviceId={host.id} />}
              {open && <LaunchSettings id={id} enabled={enabled} close={() => setExpanded('')} refresh={c.load} />}
            </section>
          );
        })}
      </div>}
      {!visible.length && <p className="ac-empty">未检测到本机 Agent。安装并登录 CLI 后刷新，或指定可执行文件路径。</p>}
      {!!missing.length && <div><Button size="sm" variant="ghost" aria-expanded={all}
        onClick={() => { setExpanded(''); setAll(!all); }}>
        {all ? '收起未检测到的 Agent' : '显示未检测到的 Agent（' + missing.length + '）'}
      </Button></div>}
    </div>
  );
}

function Connections() {
  const [tab, setTab] = useState('remote');
  const c = useRequest('connections', {}, (v) =>
    v.login && !v.login.complete && !v.login.error ? 2500 : tab === 'remote' ? 15000 : 0,
  );
  function changeTab(next) {
    setTab(next);
    if (next === 'remote') void c.load({}, true);
  }
  return (
    <section className="ac-panel">
      <PageHead title="Agento 连接" action={(tab === 'remote' || tab === 'local') &&
        <Refresh label="刷新设备" busy={c.busy} onClick={() => c.load({ action: 'refresh' })} />} />
      <div className="ac-controls ac-connection-tabs">
        <SegmentedControl id="ac-connections-tab" label="连接类型" value={tab} options={connectionTabs} onChange={changeTab} />
      </div>
      {['phone', 'access'].includes(tab) ? <ConnectionOptions key={tab} page={tab} connections={c} openRemote={() => changeTab('remote')} openLocal={() => setTab('local')} /> : <Status {...c} />}
      {c.data && tab === 'remote' && <RemoteAgents connections={c} manage={() => setTab('phone')} />}
      {c.data && tab === 'local' && <LocalAgents connections={c} />}
    </section>
  );
}
function Enhancements({ state }) {
  const view = useSyncExternalStore(state.subscribe, state.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function toggle(key, value) {
    setBusy(true);
    setError('');
    try { await state.save({ action: 'feature', key, enabled: value }); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <section className="ac-panel">
    <PageHead title="Agento 增强" />
    {!view && <Button {...btn} onClick={state.refresh}>重新加载设置</Button>}
    {error && <div role="alert">{error}</div>}
    {view && sections.map(([title, rows]) => <Group title={title} key={title}>
      <div className="ac-card ac-list">
        {rows.map(([key, label, detail]) => {
          const checked = enabled(view, key);
          return <Line key={key} title={label} detail={detail}>
            <Switch label={label} checked={checked} disabled={busy} onChange={() => toggle(key, !checked)} />
          </Line>;
        })}
      </div>
    </Group>)}
  </section>;
}

export function registerDesktopSettings(ctx, state, storeFactory, extend, rewindState, lead) {
  ctx.effect(() => {
    let timer;
    const online = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void rpc('connections', { action:'refresh' }).catch(() => {}), 1000);
    };
    window.addEventListener('online',online);
    return () => { clearTimeout(timer); window.removeEventListener('online',online); };
  });
  registerStudio(ctx, rewindState, lead, state);
  featureScope(ctx, state, 'balance', scope => registerBalance(scope, names));
  const refreshSidebar = registerSidebar(ctx, extend, rpc, storeFactory, state);
  const pages = [
    ['connections', 'Agento 连接', Connections, IconLinkOutlineRegular],
    ['enhancements', 'Agento 增强', () => <Enhancements state={state} />, IconSlidersTwoOutlineRegular],
    ['usage', 'Token 用量', Usage, IconDataOutlineRegular],
  ];
  for (const [index, [id, label, Page, Icon]] of pages.entries()) {
    function register(scope) {
      scope.slots.inject('settings.section.icon', () =>
        scope.slots.register({ name: 'settings.section.icon', id: 'agent-connect-' + id }, ({ size }) => (
          <Icon size={size} />
        )),
      );
      scope.slots.inject('settings.section', () =>
        scope.slots.register(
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
    if (id === 'usage') featureScope(ctx, state, 'usage', register);
    else register(ctx);
  }
  return refreshSidebar;
}

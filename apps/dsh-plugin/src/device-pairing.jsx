import { canExecute, grantedDevices } from '@agento/transport/desktop-grant';
import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  Input,
  Switch,
  IconChevronRightOutlineRegular,
  IconCopyOutlineRegular,
  IconShareOutlineRegular,
  IconLinkOutlineRegular,
  IconRemoteConnectionOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { brandIcon } from './brand.mjs';
import { localAgentIDs } from '@agento/core/local-launch';
import { agentNames } from '@agento/core/mentions';
import { useRequest, Status } from './requests.jsx';

const clock = (expiry) =>
  new Date(expiry).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const label = (d) => (d.name || agentNames[d.provider] || 'Agent').replace(/^本机\s*·\s*/, '');
const inactive = (s) => !s || s === '未启用' || s === '已关闭';

function ConfirmAction({ children, onConfirm, disabled }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      size="sm"
      variant={armed ? 'outline' : 'ghost'}
      disabled={disabled}
      onClick={() => {
        setArmed(!armed);
        if (armed) onConfirm();
      }}
    >
      {armed ? '确认' + children : children}
    </Button>
  );
}

function DeviceRow({ device, remove, disabled, edit }) {
  const { online, needsPairing, provider, write, error } = device;
  const agents = device.agents || [];
  const mixed = agents.some((a) => a.write) && agents.some((a) => a.write === false);
  const names =
    agents
      .map((a) =>
        [agentNames[a.provider], mixed && (a.write ? '可执行' : '仅浏览'), online && !a.online && '离线']
          .filter(Boolean)
          .join(' · '),
      )
      .join('、') || agentNames[provider];
  const access = !mixed && typeof write === 'boolean' ? (write ? '可执行' : '仅浏览') : '';
  return (
    <div className="ac-line">
      {provider && brandIcon(provider) && <img src={brandIcon(provider)} width="20" height="20" alt="" />}
      <div className="ac-main">
        <div className="ac-name">{device.label || device.name}</div>
        <div className="ac-muted">
          {[names, access, needsPairing ? '需重新配对' : error].filter(Boolean).join(' · ')}
        </div>
      </div>
      <span className="ac-indicator" data-tone={online ? 'on' : ''}>
        {online ? '在线' : '离线'}
      </span>
      {edit && (
        <Button size="sm" variant="ghost" onClick={edit}>
          管理
        </Button>
      )}
      <ConfirmAction disabled={disabled} onConfirm={remove}>
        移除
      </ConfirmAction>
    </div>
  );
}

function CopyCode({ link, expiry }) {
  const [result, setResult] = useState('');
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        icon={<IconCopyOutlineRegular size={14} />}
        onClick={async () => {
          if (Date.now() >= expiry) {
            setResult('expired');
            return;
          }
          try {
            await navigator.clipboard.writeText(link);
            setResult('copied');
          } catch {
            setResult('failed');
          }
        }}
      >
        {result === 'copied' ? '已复制' : '复制配对码'}
      </Button>
      {result === 'expired' && (
        <span role="alert" className="ac-alert">
          配对码已过期，请重新生成
        </span>
      )}
      {result === 'failed' && (
        <span role="alert" className="ac-alert">
          无法写入剪贴板，请重试
        </span>
      )}
    </>
  );
}

function useSelection(agents, grant) {
  const granted = grant ? grantedDevices(grant) : [];
  const [selection, setSelection] = useState(() => new Map(granted.map((id) => [id, canExecute(grant, id)])));
  const chosen = agents.filter((d) => selection.has(d.id));
  const ids = chosen.map((d) => d.id);
  const writeIds = ids.filter((id) => selection.get(id));
  const all = ids.length === agents.length;
  const matches =
    ids.length > 0 &&
    granted.length === ids.length &&
    ids.every((id) => granted.includes(id) && canExecute(grant, id) === selection.get(id));

  const select = (next) => setSelection(new Map(next.map((id) => [id, selection.get(id) ?? false])));
  // Only explicitly enabled rows retain write access. Removing/re-adding a
  // device, including after it goes offline, starts with read-only access.
  if (ids.length !== selection.size) select(ids);

  return { agents, ids, chosen, writeIds, selection, setSelection, select, all, matches };
}

// Starting a local adapter never adds it to a computer's grant.
function LocalChoices({ agents, catalog, pending }) {
  const { connections, openLocal, refresh } = catalog;
  if (!connections?.data) return null;
  const { installed, local } = connections.data;
  const missing = localAgentIDs.filter(
    (id) => installed?.[id] && !agents.some((a) => a.provider === id && !a.offline),
  );
  if (!missing.length && agents.length === localAgentIDs.length) return null;
  return (
    <div className="ac-share-available">
      {missing.map((provider) => (
        <div key={provider} className="ac-pair-row">
          <span className="ac-muted">
            {agentNames[provider]} · {local?.[provider] ? '尚未连接' : '已安装'}
          </span>
          {local?.[provider] ? (
            <Button size="sm" variant="ghost" onClick={openLocal}>
              查看设置
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={pending || connections.busy}
              onClick={async () => {
                if (await connections.load({ action: 'local', provider, enabled: true }))
                  await refresh({}, true);
              }}
            >
              启用 {agentNames[provider]}
            </Button>
          )}
        </div>
      ))}
      {connections.error && <Status {...connections} />}
      {agents.length + missing.length < localAgentIDs.length && (
        <Button size="sm" variant="ghost" onClick={openLocal}>
          管理本机 Agent
        </Button>
      )}
    </div>
  );
}

function AgentPicker({ value, pending, catalog }) {
  const { agents, ids, chosen, selection, setSelection, select, all } = value;
  return (
    <>
      <div className="ac-share-picker">
        <div className="ac-pair-row">
          <span className="ac-name">
            本机 Agent{' '}
            <span className="ac-muted">
              已选 {ids.length} / {agents.length}
            </span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={!!pending}
            onClick={() => select(all ? [] : agents.map((d) => d.id))}
          >
            {all ? '取消全选' : '全选'}
          </Button>
        </div>
        <div className="ac-share-choices" role="group" aria-label="共享本机 Agent">
          {agents.map((d) => (
            <label key={d.id}>
              <input
                type="checkbox"
                disabled={!!pending}
                name="ac-share-agent"
                checked={ids.includes(d.id)}
                onChange={(e) => select(e.target.checked ? [...ids, d.id] : ids.filter((id) => id !== d.id))}
              />
              {d.provider && <img src={brandIcon(d.provider)} width="18" height="18" alt="" />}
              <span>
                {label(d)}
                {d.offline && ' · 离线'}
              </span>
              <i aria-hidden="true" />
            </label>
          ))}
        </div>
      </div>
      <LocalChoices agents={agents} catalog={catalog} pending={!!pending} />
      {chosen.length > 0 && (
        <div className="ac-execution-options">
          <div className="ac-name">允许执行任务</div>
          <div className="ac-muted">开启后可收发消息、读写文件、管理会话和接收 toagent 派单。</div>
          {chosen.map((d) => (
            <div className="ac-pair-row" key={d.id}>
              <span className="ac-main">{label(d)}</span>
              <span className="ac-muted">{selection.get(d.id) ? '可执行' : '仅浏览'}</span>
              <Switch
                label={label(d) + ' 允许执行任务'}
                checked={selection.get(d.id)}
                disabled={!!pending}
                onChange={(value) => setSelection((current) => new Map(current).set(d.id, value))}
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function EditSharing({ device, local, act, close, catalog }) {
  // Keep offline grants visible so editing one Agent never drops another.
  const extra = grantedDevices(device.grant).flatMap((id, i) =>
    local.some((d) => d.id === id) ? [] : [{ id, provider: device.agents[i].provider, offline: true }],
  );
  const value = useSelection([...local, ...extra], device.grant);
  const { ids, writeIds, matches } = value;
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      if (await act('desktopUpdate', device.id, { deviceIds: ids, writeIds })) close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ac-share-body ac-share-edit">
      <AgentPicker catalog={catalog} value={value} pending={busy} />
      <div className="ac-pair-row">
        <span className="ac-muted">
          {ids.length ? '保存后对这台电脑生效。' : '如需停止全部共享，请移除此电脑。'}
        </span>
        <div className="ac-actions">
          <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button size="sm" variant="primary" disabled={!ids.length || matches || busy} onClick={save}>
            保存更改
          </Button>
        </div>
      </div>
    </div>
  );
}

function PairedDevice({ device, data, act, catalog }) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <DeviceRow
        device={device}
        disabled={!data.connected}
        remove={() => act('revoke', device.id)}
        edit={device.grant && !editing && !device.needsPairing ? () => setEditing(true) : undefined}
      />
      {editing && device.grant && (
        <EditSharing
          catalog={catalog}
          device={device}
          local={data.local || []}
          act={act}
          close={() => setEditing(false)}
        />
      )}
    </>
  );
}

function ShareAgent({ data, act, catalog, valid, pending }) {
  const agents = data.local || [];
  const [open, setOpen] = useState(!!data.link);
  const value = useSelection(agents, data.link && valid ? data.desktop : undefined);
  const { ids, writeIds, matches } = value;
  const ready = !pending && matches && valid && !!data.link;
  const access = writeIds.length ? writeIds.length + ' 个可执行' : '仅浏览';
  return (
    <div className="ac-share-agent">
      <button type="button" className="ac-pair-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconShareOutlineRegular size={18} />
        <span className="ac-main">
          <span className="ac-name">共享给另一台电脑</span>
          <span className="ac-muted">
            {ready
              ? '已选 ' + ids.length + ' 个 Agent · ' + access + ' · 配对码已生成'
              : '一次配对，共享多个本机 Agent。'}
          </span>
        </span>
        <IconChevronRightOutlineRegular size={16} />
      </button>
      {open && (
        <div className="ac-share-body">
          {agents.length === 0 ? (
            <>
              <div className="ac-pair-row">
                <span className="ac-muted">暂无在线的本机 Agent</span>
                <Button variant="outline" size="sm" onClick={catalog.openLocal}>
                  前往本机 Agent
                </Button>
              </div>
              <LocalChoices agents={agents} catalog={catalog} pending={!!pending} />
            </>
          ) : (
            <>
              <AgentPicker catalog={catalog} value={value} pending={pending} />
              <div className="ac-pair-row">
                <span className="ac-muted" role="status">
                  {pending === 'desktopPair'
                    ? '正在生成配对码…'
                    : ready
                      ? '仅供自己的电脑使用，' + clock(data.expiresAt) + ' 前有效。'
                      : valid && data.image
                        ? '生成配对码后，当前手机二维码将失效。'
                        : valid && data.link
                          ? '原配对码仍按原权限生效，请重新生成。'
                          : !data.connected
                            ? '请先启用本机共享。'
                            : data.link
                              ? '配对码已过期。'
                              : '请只发给自己的电脑。'}
                </span>
                <div className="ac-actions">
                  <Button
                    size="sm"
                    variant={ready ? 'ghost' : 'primary'}
                    disabled={!ids.length || !data.connected || !!pending}
                    onClick={() =>
                      act('desktopPair', undefined, {
                        deviceIds: ids,
                        writeIds,
                        write: writeIds.length === ids.length,
                      })
                    }
                  >
                    {ready ? '重新生成' : '生成配对码'}
                  </Button>
                  {ready && <CopyCode key={data.expiresAt} link={data.link} expiry={data.expiresAt} />}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function JoinDesktop({ desktops, act }) {
  const [link, setLink] = useState('');
  return (
    <section className="ac-group">
      <h3>接入其他电脑</h3>
      <div className="ac-card ac-list">
        <form
          className="ac-join"
          onSubmit={async (e) => {
            e.preventDefault();
            if (link.trim() && (await act('desktopAdd', undefined, { link: link.trim() }))) setLink('');
          }}
        >
          <Input
            icon={<IconLinkOutlineRegular size={16} />}
            type="password"
            autoComplete="off"
            aria-label="电脑配对码"
            placeholder="粘贴另一台电脑生成的配对码"
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={!link.trim()}>
            连接
          </Button>
        </form>
        {desktops.map((d) => (
          <DeviceRow key={d.id} device={d} remove={() => act('desktopRemove', d.id)} />
        ))}
      </div>
    </section>
  );
}

export function DevicePairing({ run, openLocal, connections }) {
  const [ticket, setPending] = useState(null);
  const pending = ticket?.op;
  const q = useRequest('tools', { action: 'phoneState' }, (d) =>
    pending ? 800 : d.enabled && !d.connected ? 1200 : d.enabled || d.desktops?.length ? 3500 : 0,
  );
  const { data: d, load } = q;
  const started = useRef(false),
    requested = useRef(false);
  const [expired, setExpired] = useState(null);
  const expiry = d?.expiresAt;
  useEffect(() => {
    if (!expiry) return;
    const timer = setTimeout(() => setExpired(expiry), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [expiry]);
  const valid = !!expiry && expiry !== expired;
  if (
    pending &&
    d &&
    (!d.connected ||
      (d.expiresAt && d.expiresAt !== ticket.expiry && (pending === 'pair' ? d.image : d.link)))
  )
    setPending(null);
  const act = React.useCallback(
    async (op, deviceId, extra) => {
      if (op === 'enable') requested.current = false;
      if (op === 'pair' || op === 'desktopPair') {
        requested.current = true;
        setPending({ op, expiry });
      }
      if (!(await run('phone', { op, deviceId, ...extra }))) {
        setPending(null);
        return false;
      }
      await load({}, true);
      return true;
    },
    [run, load, expiry],
  );
  // Both kinds of ticket share a single slot. Never rotate a desktop code
  // while the user is setting up a computer, including between poll responses.
  useEffect(() => {
    if (!d || q.busy || q.error) return;
    if (!started.current && !d.enabled && !d.paused && (!d.status || d.status === '未启用')) {
      started.current = true;
      void act('enable');
    } else if (
      d.enabled &&
      d.connected &&
      d.devices?.every((v) => v.needsPairing) &&
      !d.image &&
      !d.link &&
      !d.desktop &&
      !pending &&
      !requested.current
    ) {
      void act('pair');
    }
  }, [d, q.busy, q.error, act, pending]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPending(null), 10000);
    return () => clearTimeout(timer);
  }, [pending]);
  if (!d)
    return (
      <>
        <Status {...q} />
        {q.error && <Button onClick={() => load()}>重试</Button>}
      </>
    );
  const catalog = { connections, openLocal, refresh: load };
  const devices = d.devices || [];
  const qr = !pending && valid && !!d.image;
  const needsPairing = devices.some((v) => v.needsPairing);
  const status = d.connected ? '已连接' : d.enabled ? '连接中' : d.paused ? '已停用' : '未连接';
  return (
    <div className="ac-pairing">
      <Status {...q} />
      {q.error && (
        <div>
          <Button size="sm" variant="outline" onClick={() => load()}>
            重新读取设备
          </Button>
        </div>
      )}
      <section className="ac-group">
        <div className="ac-group-head">
          <h3>共享本机</h3>
          <div className="ac-actions">
            <span className="ac-indicator" data-tone={d.connected ? 'on' : d.enabled ? 'wait' : ''}>
              {status}
            </span>
            {d.enabled ? (
              <ConfirmAction onConfirm={() => act('disable')}>停用共享</ConfirmAction>
            ) : (
              <Button size="sm" variant="outline" onClick={() => act('enable')}>
                {d.paused ? '启用共享' : '重新连接'}
              </Button>
            )}
          </div>
        </div>
        {!inactive(d.status) && d.status !== '已连接' && (
          <span className="ac-muted ac-note" role="status">
            {d.status}
          </span>
        )}
        <div className="ac-card ac-list">
          <div className="ac-pair-row ac-pair-mobile">
            {qr ? (
              <div className="ac-qr">
                <img width="124" height="124" alt="手机配对二维码" src={'data:image/png;base64,' + d.image} />
              </div>
            ) : (
              <IconRemoteConnectionOutlineRegular size={18} />
            )}
            <div className="ac-main">
              <div className="ac-name">{qr ? '用手机扫码配对' : '连接手机'}</div>
              <div className="ac-muted">
                {qr
                  ? '打开 Agento App 扫码，连接本机。'
                  : pending === 'pair'
                    ? '正在生成二维码…'
                    : !d.enabled
                      ? '启用共享后，用 Agento App 扫码连接。'
                      : valid && d.link
                        ? '生成二维码后，当前电脑配对码将失效。'
                        : needsPairing
                          ? '有设备需要重新扫码配对。'
                          : d.image
                            ? '二维码已过期，请重新生成。'
                            : '使用 Agento App 继续本机对话。'}
              </div>
              {qr && <div className="ac-caption">仅可使用一次，{clock(expiry)} 前有效</div>}
            </div>
            {d.connected && (
              <Button variant="outline" size="sm" disabled={!!pending} onClick={() => act('pair')}>
                {qr ? '重置二维码' : needsPairing ? '重新配对' : '生成二维码'}
              </Button>
            )}
          </div>
          <ShareAgent data={d} act={act} valid={valid} catalog={catalog} pending={pending} />
          {devices.map((v) => (
            <PairedDevice catalog={catalog} key={v.id} device={v} data={d} act={act} />
          ))}
        </div>
      </section>
      <JoinDesktop desktops={d.desktops || []} act={act} />
    </div>
  );
}

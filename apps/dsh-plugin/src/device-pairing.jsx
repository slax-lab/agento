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

export function DeviceRow({ device, remove, disabled, edit, action = '移除', confirm = true }) {
  const { online, needsPairing, provider, write, error } = device;
  const agents = device.agents || [];
  const mixed = agents.some((a) => a.write) && agents.some((a) => a.write === false);
  const names =
    agents
      .map((a) =>
        [
          a.name === '本机 DSH' ? '' : agentNames[a.provider],
          a.name,
          mixed && (a.write ? '可执行' : '仅浏览'),
          online && !a.online && '离线',
        ]
          .filter(Boolean)
          .join(' · '),
      )
      .join('、') || agentNames[provider];
  const access =
    (agents.length || provider) && !mixed && typeof write === 'boolean' ? (write ? '可执行' : '仅浏览') : '';
  return (
    <div className="ac-line ac-computer">
      {provider && brandIcon(provider) ? (
        <img src={brandIcon(provider)} width="20" height="20" alt="" />
      ) : agents.length || device.automation || device.grant ? (
        <IconRemoteConnectionOutlineRegular size={18} />
      ) : null}
      <div className="ac-main">
        <div className="ac-name">{device.label || device.name}</div>
        <div className="ac-muted">
          {[
            names,
            access,
            (device.automation || device.grant?.automation) && '可管理自动化',
            needsPairing ? '需重新配对' : error,
          ]
            .filter(Boolean)
            .join(' · ')}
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
      {remove &&
        (confirm ? (
          <ConfirmAction disabled={disabled} onConfirm={remove}>
            {action}
          </ConfirmAction>
        ) : (
          <Button size="sm" variant="ghost" onClick={remove}>
            {action}
          </Button>
        ))}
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
  const [automation, setAutomation] = useState(grant?.automation === true);
  const [extra, setExtra] = useState({
    manage: !!grant?.manage,
    dispatch: !!grant?.dispatch,
    board: !!grant?.board,
    remoteSchedules: !!grant?.remoteSchedules,
  });
  const granted = grant ? grantedDevices(grant) : [];
  const [selection, setSelection] = useState(
    () => new Map(granted.map((id) => [id, canExecute(grant, id) ? 3 : grant.fileIds?.includes(id) ? 2 : 1])),
  );
  const chosen = agents.filter((d) => selection.has(d.id));
  const ids = chosen.map((d) => d.id);
  const writeIds = ids.filter((id) => selection.get(id) === 3);
  const all = ids.length === agents.length;
  const matches =
    (ids.length > 0 || automation) &&
    automation === (grant?.automation === true) &&
    Object.entries(extra).every(([k, v]) => v === !!grant?.[k]) &&
    granted.length === ids.length &&
    ids.every(
      (id) =>
        granted.includes(id) &&
        (canExecute(grant, id) ? 3 : grant.fileIds?.includes(id) ? 2 : 1) === selection.get(id),
    );

  const select = (next) => setSelection(new Map(next.map((id) => [id, selection.get(id) ?? 1])));
  // Only explicitly enabled rows retain write access. Removing/re-adding a
  // device, including after it goes offline, starts with read-only access.
  if (ids.length !== selection.size) select(ids);

  return {
    automation,
    setAutomation,
    extra,
    setExtra,
    rights: { ...extra, fileIds: ids.filter((id) => selection.get(id) === 2) },
    agents,
    ids,
    chosen,
    writeIds,
    selection,
    setSelection,
    select,
    all,
    matches,
  };
}

function AgentPicker({ value, catalog, pending }) {
  const { agents, selection, select, setSelection, ids, automation, setAutomation } = value;
  const [query, search] = useState('');
  const visible = agents.filter((d) =>
    [agentNames[d.provider], label(d)].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const all = visible.every((d) => selection.has(d.id));
  const other = ids.filter((id) => !visible.some((d) => d.id === id));
  return (
    <>
      <div className="ac-forward">
        {agents.length > 0 && (
          <div className="ac-pair-row">
            <span className="ac-main ac-muted">
              已选 {ids.length} / {agents.length}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={!!pending || !visible.length}
              onClick={() => select(all ? other : [...other, ...visible.map((d) => d.id)])}
            >
              {all ? '取消全选' : '全选'}
            </Button>
          </div>
        )}
        {agents.length > 6 && (
          <Input placeholder="搜索设备或 Agent" value={query} onChange={(e) => search(e.target.value)} />
        )}
        {!visible.length && (
          <span className="ac-muted">
            {agents.length ? '没有匹配的设备' : '暂无在线 Agent。可先接入设备，或仅共享自动化。'}
          </span>
        )}
        {[true, false].map((remote) => {
          const rows = visible.filter((d) => !!d.remote === remote);
          return (
            rows.length > 0 && (
              <div key={String(remote)}>
                <div className="ac-caption">{remote ? '远程 Agent' : '本机 Agent'}</div>
                {rows.map((d) => {
                  const name =
                    d.provider === 'deepseek' && !remote ? '本机 DSH' : agentNames[d.provider] || d.provider;
                  const access = selection.get(d.id) || 0;
                  return (
                    <div key={d.id} className="ac-forward-row">
                      {brandIcon(d.provider) && (
                        <img width="20" height="20" alt="" src={brandIcon(d.provider)} />
                      )}
                      <div className="ac-main">
                        <span className="ac-name">
                          {name}
                          {d.offline ? ' · 离线' : ''}
                        </span>
                        {remote && (
                          <span title={label(d)} className="ac-muted">
                            {label(d)}
                          </span>
                        )}
                      </div>
                      <div role="group" aria-label={name + ' ' + label(d)} className="ac-forward-mode">
                        {['关闭', '对话', '含文件', '可执行'].map((title, i) => (
                          <button
                            key={title}
                            type="button"
                            aria-pressed={i === access}
                            disabled={!!pending}
                            onClick={() => {
                              const next = new Map(selection);
                              if (i) next.set(d.id, i);
                              else next.delete(d.id);
                              setSelection(next);
                            }}
                          >
                            {title}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          );
        })}
        {!!agents.length && (
          <div className="ac-muted">
            只读可查看会话。可执行允许发消息、操作文件和管理会话。本机 DSH
            只共享原生会话，自动化权限需单独开启。
          </div>
        )}
        <div className="ac-actions">
          <Button size="sm" variant="ghost" onClick={catalog.openRemote}>
            接入远程 Agent
          </Button>
          <Button size="sm" variant="ghost" onClick={catalog.openLocal}>
            管理本机 Agent
          </Button>
        </div>
      </div>
      <span className="ac-muted">
        对话仅供查看。含文件还可读取附件、项目文件和 Git 改动。可执行包含上述权限。
      </span>
      {[
        ['manage', '管理 Agent 授权', '允许为可执行 Agent 办理 MCP 登录授权。'],
        ['dispatch', '允许 @Agent 调度', '可让可执行 Agent 调用主机上的其他设备，派单仍需确认。'],
        ...(automation
          ? [
              ['remoteSchedules', '管理转发的 DSH Web 定时任务', '仅适用于已允许执行的 DSH Web 设备。'],
              ['board', '管理远程看板', '可查看收件箱和任务详情、验收、回复及管理已绑定的机器人。'],
            ]
          : []),
      ].map(([key, title, detail]) => (
        <div key={key} className="ac-pair-row ac-auto-grant">
          <div className="ac-main">
            <div className="ac-name">{title}</div>
            <span className="ac-muted">{detail}</span>
          </div>
          <Switch
            label={title}
            checked={value.extra[key]}
            disabled={!!pending}
            onChange={(v) => value.setExtra({ ...value.extra, [key]: v })}
          />
        </div>
      ))}
      <div className="ac-pair-row ac-auto-grant">
        <div className="ac-main">
          <div className="ac-name">管理这台电脑的自动化</div>
          <span className="ac-muted">
            可读写、运行和删除全部 DSH 定时任务与看板规则。可通过任务调用未共享的 Agent，仅授权给自己的电脑。
          </span>
        </div>
        <Switch
          label="管理这台电脑的自动化"
          checked={automation}
          disabled={!!pending}
          onChange={setAutomation}
        />
      </div>
    </>
  );
}

function EditSharing({ device, local, act, close, catalog }) {
  // Keep offline grants visible so editing one Agent never drops another.
  const extra = grantedDevices(device.grant).flatMap((id, i) =>
    local.some((d) => d.id === id)
      ? []
      : [
          {
            id,
            provider: JSON.parse(id)[0],
            name: device.agents[i]?.name || JSON.parse(id)[1],
            remote: JSON.parse(id)[1] !== 'localhost',
            offline: true,
          },
        ],
  );
  const value = useSelection([...local, ...extra], device.grant);
  const { ids, writeIds, matches } = value;
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      if (
        await act('desktopUpdate', device.id, {
          deviceIds: ids,
          automation: value.automation,
          rights: value.rights,
          writeIds,
        })
      )
        close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ac-share-body ac-share-edit">
      <AgentPicker catalog={catalog} value={value} pending={busy} />
      <div className="ac-pair-row">
        <span className="ac-muted">
          {ids.length || value.automation ? '保存后对这台电脑生效。' : '如需停止全部共享，请移除此电脑。'}
        </span>
        <div className="ac-actions">
          <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={(!ids.length && !value.automation) || matches || busy}
            onClick={save}
          >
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
        device={data.connected ? device : { ...device, online: false }}
        action={device.grant ? '撤销共享' : '移除'}
        remove={() => act('revoke', device.id)}
        edit={device.grant && !editing && !device.needsPairing ? () => setEditing(true) : undefined}
      />
      {editing && device.grant && (
        <EditSharing
          catalog={catalog}
          device={device}
          local={data.shareable || data.local || []}
          act={act}
          close={() => setEditing(false)}
        />
      )}
    </>
  );
}

function ShareAgent({ data, act, catalog, valid, pending }) {
  const agents = data.shareable || data.local || [];
  const [open, setOpen] = useState(!!data.link);
  const value = useSelection(agents, data.link && valid ? data.desktop : undefined);
  const { ids, writeIds, matches } = value;
  const ready = !pending && matches && valid && !!data.link;
  const access = !ids.length ? '仅管理自动化' : writeIds.length ? writeIds.length + ' 个可执行' : '仅浏览';
  return (
    <div className="ac-share-agent">
      <button type="button" className="ac-pair-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconShareOutlineRegular size={18} />
        <span className="ac-main">
          <span className="ac-name">共享给另一台电脑</span>
          <span className="ac-muted">
            {ready
              ? '已选 ' + ids.length + ' 个 Agent · ' + access + ' · 配对码已生成'
              : '按设备选择本机和远程 Agent，设置访问权限。'}
          </span>
        </span>
        <IconChevronRightOutlineRegular size={16} />
      </button>
      {open && (
        <div className="ac-share-body">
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
                disabled={(!ids.length && !value.automation) || !data.connected || !!pending}
                onClick={() =>
                  act('desktopPair', undefined, {
                    deviceIds: ids,
                    automation: value.automation,
                    rights: value.rights,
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
          <DeviceRow key={d.id} device={d} action="断开整台电脑" remove={() => act('desktopRemove', d.id)} />
        ))}
      </div>
    </section>
  );
}

export function DevicePairing({ run, openLocal, openRemote, connections }) {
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
      if (['revoke', 'desktopUpdate', 'desktopAdd', 'desktopRemove'].includes(op))
        void connections.load({}, true);
      return true;
    },
    [run, load, expiry, connections],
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
  const catalog = { connections, openLocal, openRemote, refresh: load };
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
          <ShareAgent data={d} act={act} valid={valid} catalog={catalog} pending={pending} />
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
          {devices.map((v) => (
            <PairedDevice catalog={catalog} key={v.id} device={v} data={d} act={act} />
          ))}
        </div>
      </section>
      <JoinDesktop desktops={d.desktops || []} act={act} />
    </div>
  );
}

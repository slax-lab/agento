import { agentProfile, projectOptions } from '@agento/core/agent-profiles';
import { AgentDevice, Projects } from './workspace.jsx';
import React, { useEffect, useMemo, useState } from 'react';
import * as Switch from '@radix-ui/react-switch';
import { Plus, Trash2, ShieldCheck, Bot, RefreshCw, ChevronDown } from 'lucide-react';
import { BotSetup } from './bot.jsx';
import { botReplies } from './permissions.mjs';
const permissions = {
  chat: '与 Agent 对话',
  create: '创建任务',
  assign: '指派 Agent',
  execute: '执行任务',
  check: '勾选检查项',
};
const taskRights = ['create', 'assign', 'check'];
function Rights({ allow, change, keys = Object.keys(permissions) }) {
  return (
    <div className="kb-perms">
      {keys.map((k) => [k, permissions[k]]).map(([k, name]) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={allow.includes(k)}
            onChange={(e) => change(e.target.checked ? [...allow, k] : allow.filter((x) => x !== k))}
          />
          {name}
        </label>
      ))}
    </div>
  );
}

// Each capability is a card. Turn one on, then open it for its settings.
// Only a card with settings to show looks and acts like it can be opened.
function Capability({ title, summary, on, toggle, disabled = false, open: initial = false, children }) {
  const [open, setOpen] = useState(initial);
  const expandable = !!children && (on !== false || !toggle);
  const shown = open && expandable;
  const heading = (
    <>
      <b>{title}</b>
      <small>{summary}</small>
    </>
  );
  return (
    <section className={'kb-cap' + (on === false ? ' off' : '') + (shown ? ' open' : '')}>
      <div className="kb-cap-head">
        {expandable ? (
          <button className="kb-cap-title" aria-expanded={shown} onClick={() => setOpen(!open)}>
            {heading}
          </button>
        ) : (
          <div className="kb-cap-title">{heading}</div>
        )}
        {expandable && <ChevronDown size={16} className="kb-cap-chevron" aria-hidden />}
        {toggle && (
          <Switch.Root
            className="kb-switch"
            aria-label={title}
            checked={!!on}
            disabled={disabled}
            onCheckedChange={(x) => {
              toggle(x);
              if (x) setOpen(true);
            }}
          >
            <Switch.Thumb />
          </Switch.Root>
        )}
      </div>
      {shown && <div className="kb-cap-body">{children}</div>}
    </section>
  );
}

// Other people's Agents call this shared Agent over MCP or as an OpenAI-
// compatible model, through the Agento relay. Each caller gets its own token.
function ExternalAccess({ rpc, run }) {
  const [state, set] = useState();
  const [name, setName] = useState('');
  const [execute, setExecute] = useState(false);
  const [token, setToken] = useState('');
  const call = (input) => run(async () => set(await rpc('agentApi', input)));
  useEffect(() => {
    rpc('agentApi', { op: 'list' }).then(set, () => set({ available: false }));
  }, [rpc]);
  if (!state) return null;
  const copy = (text) => navigator.clipboard?.writeText(text);
  return (
    <Capability
      title="外部 Agent 接入"
      summary={state.enabled ? '别人的 Agent 可以用 MCP 或 OpenAI 接口调用' : '经 Agento 中转开放 MCP 和 OpenAI 兼容接口'}
      on={state.enabled}
      disabled={!state.available}
      toggle={(enabled) => call({ op: 'enable', enabled })}
    >
      {!state.available && <small>请先更新 Agento，并在「设备配对」中连接中转服务器。</small>}
      {state.mcp && (
        <div className="kb-api-urls">
          <label>
            MCP 地址
            <input readOnly value={state.mcp} onFocus={(e) => e.target.select()} />
          </label>
          <label>
            OpenAI Base URL（模型 {state.model}）
            <input readOnly value={state.openai} onFocus={(e) => e.target.select()} />
          </label>
        </div>
      )}
      {state.enabled && !state.mcp && <small>中转服务器未连接，暂时无法生成地址。</small>}
      <small>请求经中转明文转发到这台电脑。只把凭证发给信任的人，执行权限会在独立工作树里运行代码。</small>
      {state.tokens?.map((t) => (
        <div key={t.id} className="kb-line kb-api-token">
          <span>
            {t.name} · {t.allow.includes('execute') ? '可执行' : '仅对话'}
            {t.lastUsed ? ' · 最近 ' + new Date(t.lastUsed).toLocaleString() : ''}
          </span>
          <button onClick={() => call({ op: 'revoke', id: t.id })}>
            <Trash2 size={14} />
            吊销
          </button>
        </div>
      ))}
      {token && (
        <div className="kb-api-urls">
          <label>
            新凭证（只显示这一次）
            <input readOnly value={token} onFocus={(e) => e.target.select()} />
          </label>
          <button onClick={() => copy(token)}>复制</button>
        </div>
      )}
      <div className="kb-line">
        <input placeholder="调用方名称，例如：前端组" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <label>
          <input type="checkbox" checked={execute} onChange={(e) => setExecute(e.target.checked)} />
          允许执行
        </label>
        <button
          disabled={!name.trim()}
          onClick={() =>
            run(async () => {
              const next = await rpc('agentApi', { op: 'create', name, allow: execute ? ['execute'] : [] });
              setToken(next.token);
              setName('');
              set(next);
            })
          }
        >
          <Plus size={14} />
          新建凭证
        </button>
      </div>
      {!!state.audit?.length && (
        <details>
          <summary>最近调用</summary>
          {state.audit.slice(0, 20).map((a, i) => (
            <small key={i} className="kb-api-audit">
              {new Date(a.at).toLocaleString()} · {a.caller} · {a.kind} · {a.status} · {a.seconds}s · {a.text}
            </small>
          ))}
        </details>
      )}
    </Capability>
  );
}

export function Sharing({ ctx, rpc, run, close, Toggle, entry }) {
  const fresh = entry.id === 'new';
  const [busy, pending] = useState(false);
  const [removing, remove] = useState(false);
  const [v, setDraft] = useState(() => ({
    members: [],
    reaction: true,
    stream: true,
    defaults: entry.config.account ? [] : ['chat'],
    groupMentions: !entry.config.account,
    enabled: true,
    ...entry.config,
    profile: entry.config.profile ?? entry.bot.profile ?? '',
    ...botReplies(entry.bot, true),
    replyDone: botReplies(entry.bot, true).replyDone ?? true,
  }));
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [deviceError, deviceFail] = useState('');
  const [devices, list] = useState([]),
    [result, load] = useState();
  const patch = (x) => setDraft((old) => ({ ...old, ...x }));
  const device = devices.find((d) => d.id === v.deviceId);
  const ready = !!device?.online && !device.reconnecting;
  const query = useMemo(
    () => (ready && v.cwd ? { deviceId: v.deviceId, cwd: v.cwd, revision } : null),
    [ready, v.deviceId, v.cwd, revision],
  );
  const { caps, error } = result?.query === query ? result : {};
  const worktree = caps?.worktree && (!v.additionalDirs?.length || caps.multiWorktree !== false);
  const missingSkill = !!(
    caps &&
    v.skill &&
    (caps.skills.filter((s) => s.name === v.skill).length !== 1 ||
      !caps.skills.some((s) => s.name === v.skill && (s.path || '') === (v.path || '')))
  );
  const legacy = agentProfile(device).share;
  const modes = caps?.permissions || [];
  const runtimePermission = v.runtimePermission ?? (fresh ? caps?.preferredPermission : '') ?? '';
  const mode = modes.find((item) => item.id === runtimePermission);
  const modeName = (id) => modes.find((item) => item.id === id)?.name || id;
  const unrestricted = ['full-access', 'auto', 'bypassPermissions'].includes(runtimePermission);
  const member = (i, x) => patch({ members: v.members.map((m, j) => (j === i ? { ...m, ...x } : m)) });
  const kanban = [v.defaults, ...v.members.map((m) => m.allow)].some((a) => a.some((k) => taskRights.includes(k)));
  const rightKeys = kanban ? Object.keys(permissions) : ['chat', 'execute'];
  // Board tasks follow the same audience as chat.
  const setKanban = (on) =>
    patch({
      defaults: on
        ? [...new Set([...v.defaults, ...(v.defaults.includes('chat') ? taskRights : [])])]
        : v.defaults.filter((k) => !taskRights.includes(k)),
      members: v.members.map((m) => ({
        ...m,
        allow: on
          ? [...new Set([...m.allow, ...(m.allow.includes('chat') ? taskRights : [])])]
          : m.allow.filter((k) => !taskRights.includes(k)),
      })),
    });
  const executors = v.defaults.includes('execute')
    ? '所有可联系机器人的成员'
    : v.members.filter((m) => m.allow.includes('execute')).length
      ? v.members.filter((m) => m.allow.includes('execute')).length + ' 位成员'
      : '';
  const rightsSummary =
    (v.defaults.length ? '所有人 · ' + v.defaults.filter((k) => rightKeys.includes(k)).map((k) => permissions[k]).join('、') : '仅限个人例外') +
    (v.members.length ? ' · ' + v.members.length + ' 个例外' : '');
  useEffect(() => {
    let valid = true,
      timer;
    let attempts = 0;
    async function read(force) {
      let pending = true;
      try {
        const rows = await rpc('sharedDevices', { refresh: force });
        if (!valid) return;
        list(rows);
        deviceFail('');
        pending = !rows.length || rows.some((d) => !d.online || d.reconnecting);
      } catch (e) {
        if (valid) {
          list([]);
          deviceFail(e.message);
        }
      } finally {
        if (valid) {
          setLoading(false);
          const interval = pending && attempts++ < 10 ? 1500 : 8000;
          timer = setTimeout(() => read(false), interval);
        }
      }
    }
    read(revision > 0);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [rpc, revision]);
  useEffect(() => {
    if (!query) return;
    let valid = true;
    rpc('sharedOptions', { deviceId: query.deviceId, cwd: query.cwd })
      .then((x) => {
        if (valid) load({ query, caps: x });
      })
      .catch((e) => {
        if (valid) load({ query, error: e.message });
      });
    return () => {
      valid = false;
    };
  }, [query, rpc]);
  const save = () =>
    run(async () => {
      await rpc('sharing', {
        ...v,
        shareId: entry.id,
        runtimePermission,
      });
      close();
    });
  return (
    <>
      <h2>
        <Bot size={20} />
        {fresh ? '添加共享 Agent' : '编辑共享 Agent'}
      </h2>
      <div className="kb-line kb-share-name">
        <input
          aria-label="共享 Agent 名称"
          placeholder="名称（默认使用机器人名称）"
          maxLength={64}
          value={v.name || ''}
          onChange={(e) => patch({ name: e.target.value })}
        />
        {entry.config.account && (
          <fieldset disabled={busy}>
            <Toggle label="启用" value={v.enabled} onChange={(enabled) => patch({ enabled })} />
          </fieldset>
        )}
      </div>
      {v.enabled ? (
        <>
          <BotSetup
            features={{
              shared: true,
              groupMentions: v.groupMentions,
              stream: v.stream,
              reaction: v.reaction,
            }}
            rpc={rpc}
            profile={v.profile}
            pending={pending}
            select={(profile) => patch({ profile })}
          />
          <Capability
            title="运行环境"
            open={fresh}
            summary={[device?.label || v.label, v.model, v.skill].filter(Boolean).join(' · ') || '选择设备、项目和模型'}
          >
          <div className="kb-line kb-source-heading">
            <small>设备、项目、模型和 Skill</small>
            <button
              disabled={loading}
              onClick={() => {
                setLoading(true);
                refresh((n) => n + 1);
              }}
            >
              <RefreshCw size={14} />
              刷新设备
            </button>
          </div>
          <AgentDevice
            devices={devices}
            value={v.deviceId}
            missing={v.label}
            change={(deviceId) =>
              patch({
                deviceId,
                cwd: '',
                additionalDirs: [],
                model: '',
                skill: '',
                path: '',
                runtimePermission: fresh ? undefined : '',
              })
            }
          />
          <Projects
            key={v.deviceId}
            {...{ device, rpc, ctx }}
            paths={v.cwd ? [v.cwd, ...(v.additionalDirs || [])] : []}
            multiple={caps?.multiProject ?? (device?.multiProject && projectOptions(device || {}).multi)}
            change={([cwd = '', ...additionalDirs]) =>
              patch({ cwd, additionalDirs, ...(cwd !== v.cwd && { skill: '', path: '' }) })
            }
          />
          {v.additionalDirs?.length > 0 && caps && !caps.multiProject && (
            <p role="alert">该设备需要更新才能使用多项目工作区</p>
          )}
          <div className="kb-pair">
            <label>
              模型
              <select
                value={v.model || ''}
                disabled={!caps}
                onChange={(e) => patch({ model: e.target.value })}
              >
                <option value="">选择模型</option>
                {caps?.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Skill（可选）
              <select
                disabled={!caps}
                value={v.skill || ''}
                onChange={(e) =>
                  patch({
                    skill: e.target.value,
                    path: caps.skills.find((x) => x.name === e.target.value)?.path || '',
                  })
                }
              >
                <option value="">{ready && v.cwd && !caps && !error ? '正在读取…' : '不使用 Skill'}</option>
                {missingSkill && (
                  <option disabled value={v.skill}>
                    {v.skill} · 请重新选择
                  </option>
                )}
                {caps?.skills.map((s, i) => (
                  <option
                    key={i}
                    title={s.path}
                    value={s.name}
                    disabled={caps.skills.filter((x) => x.name === s.name).length > 1}
                  >
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {caps && (
            <label className="kb-prompt">
              <span>工作区运行权限</span>
              <select
                aria-label="工作区运行权限"
                value={runtimePermission}
                disabled={!caps.preferredPermission}
                onChange={(e) => patch({ runtimePermission: e.target.value })}
              >
                {(!fresh || !caps.preferredPermission) && (
                  <option value="">
                    沿用原设置 · 对话 {modeName(legacy?.chat)} / 任务 {modeName(legacy?.execute)}
                  </option>
                )}
                {runtimePermission && !mode && (
                  <option disabled value={runtimePermission}>
                    原权限不可用，请重新选择
                  </option>
                )}
                {modes.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name || p.id}
                  </option>
                ))}
              </select>
              <small>
                {!caps.preferredPermission
                  ? '更新 Agento 连接至 0.4.121 后可选择运行权限。'
                  : unrestricted
                    ? '对话和任务都使用此权限。可对话的成员能直接触发命令和文件修改，访问范围可能超出工作区。请只授权可信成员。'
                    : mode?.detail || '此设置用于共享对话和任务执行，不改变成员的看板权限。'}
              </small>
            </label>
          )}
          {deviceError && <small role="alert">{deviceError}</small>}
          {!loading && !deviceError && devices.length > 0 && (!device || !ready) && (
            <small role="status">
              {device?.pairingRequired || (!device && devices.some((d) => d.pairingRequired))
                ? '请在 Agento 连接中完成 Codex 配对。'
                : v.deviceId
                  ? '等待设备就绪，连接后自动加载工作区和模型。'
                  : '请选择已连接的 Agent 和设备。'}
            </small>
          )}
          {error && <small role="alert">{error}</small>}
          {!error && loading && <small>正在读取设备…</small>}
          {!deviceError && !error && !loading && !devices.length && (
            <small>请在 Agento 中连接 Codex、Kimi Code、OpenCode 或 Claude Code。</small>
          )}
          <small>
            私聊按人隔离。群里每次 @ 都在原消息下开话题，同一话题的成员共用上下文。每次发言都单独核验身份和权限。
          </small>
          {!worktree && caps && <small>该设备暂不支持需要临时工作树的代码任务。</small>}
          {agentProfile(device).protocol === 'kimi' && (
            <small>
              启用任务操作后，保存时复用这台主机的 Agento MCP，未配置时自动注册一次。其他 Kimi
              窗口可能看到工具名，仅当前授权的飞书消息可调用。
            </small>
          )}
          <label className="kb-prompt">
            <span>
              提示词（可选）<small>{(v.prompt || '').length} / 6000</small>
            </span>
            <textarea
              rows={3}
              maxLength={6000}
              value={v.prompt || ''}
              onChange={(e) => patch({ prompt: e.target.value })}
              placeholder="例如，先用业务语言解释问题，缺少验收标准时先询问。"
            />
            <small>
              每轮问答和任务执行都会带上，可与 Skill 一起使用。提示词会出现在对话中，请勿填写密钥。
            </small>
          </label>
          </Capability>
          <Capability title="成员权限" summary={rightsSummary}>
          <div className="kb-members">
            <div>
              <b>全局权限</b>
              <small>
                {v.defaults.length
                  ? '适用于所有可联系此机器人的人，个人例外除外。'
                  : '仅允许下方单独授权的成员使用。'}
              </small>
              <Rights keys={rightKeys} allow={v.defaults} change={(defaults) => patch({ defaults })} />
            </div>
          </div>
          <div className="kb-line kb-exceptions">
            <b>个人例外</b>
            <button
              onClick={() => patch({ members: [...v.members, { name: '', id: '', allow: [...v.defaults] }] })}
            >
              <Plus size={15} />
              添加例外
            </button>
          </div>
          <small>个人权限替代全局配置。全部取消可禁止该成员，移除例外则恢复全局权限。</small>
          {v.members.length > 0 && (
            <div className="kb-members">
              {v.members.map((m, i) => (
                <div key={i}>
                  <div className="kb-line">
                    <input
                      aria-label="备注"
                      value={m.name}
                      placeholder="备注"
                      onChange={(e) => member(i, { name: e.target.value })}
                    />
                    <input
                      aria-label="飞书 Open ID"
                      value={m.id}
                      placeholder="飞书 Open ID · ou_…"
                      onChange={(e) => member(i, { id: e.target.value })}
                    />
                    <button
                      aria-label="移除例外"
                      onClick={() => patch({ members: v.members.filter((_, j) => i !== j) })}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <Rights keys={rightKeys} allow={m.allow} change={(allow) => member(i, { allow })} />
                  {!m.allow.length && <small>此人不可使用共享 Agent</small>}
                </div>
              ))}
            </div>
          )}
          </Capability>
          <Capability
            title="群里 @"
            on={!!v.groupMentions}
            toggle={(groupMentions) => patch({ groupMentions })}
            summary="在群里 @ 机器人时，在原消息下开话题回复。话题里的追问接着同一段对话。"
          >
            <small>需把机器人加进群，并授予群 @ 消息、读取消息和发送消息权限。只显示名称不会触发 Agent。</small>
          </Capability>
          <Capability
            title="直接执行"
            on={!!v.directRun}
            disabled={!worktree}
            toggle={(directRun) => patch({ directRun })}
            summary={
              worktree
                ? '有「执行」权限的成员发消息后，Agent 直接在独立工作树里审查、排查或修改，不用建卡。'
                : caps
                  ? '该设备不支持独立工作树，无法直接执行。'
                  : '选择设备和工作区后可开启。'
            }
          >
            <small>
              {executors
                ? '当前 ' + executors + '可直接执行。'
                : '还没有成员拥有「执行」权限，请在成员权限中授予。'}
              工作树在对话空闲 30 分钟后自动清理，有未提交或未推送改动的会保留。工作树不限制系统权限，只把执行权授予可信成员。
            </small>
          </Capability>
          <Capability
            title="看板任务"
            on={kanban}
            toggle={setKanban}
            summary="成员可以让 Agent 创建任务和待办、指派和勾选检查项。指派和执行由你在任务中放行，最终由你验收。"
          >
            <Toggle
              label="完成后回复原消息"
              value={v.replyDone}
              onChange={(replyDone) => patch({ replyDone })}
              hint="仅对已开启来源关联的任务生效。"
            />
          </Capability>
          <Capability
            title="回复体验"
            summary={[v.stream && '流式卡片', v.reaction && '处理表情'].filter(Boolean).join(' · ') || '一次性回复'}
          >
            <div className="kb-options">
              <Toggle
                label="流式回复"
                value={v.stream}
                onChange={(stream) => patch({ stream })}
                hint="在同一张卡片上逐步显示答案、当前步骤和用时。需飞书「创建与更新卡片」权限。"
              />
              <Toggle
                label="处理表情"
                value={v.reaction}
                onChange={(reaction) => patch({ reaction })}
                hint="收到消息时添加表情，回复后移除。"
              />
            </div>
          </Capability>
        </>
      ) : (
        <small>停用将停止此 Agent 的消息监听和回复，保留配置和历史任务。</small>
      )}
      {!fresh && !entry.id && <ExternalAccess rpc={rpc} run={run} />}
      {removing && <small role="alert">移除此共享 Agent？本地任务、飞书应用和历史会话都会保留。</small>}
      <footer className="kb-share-footer">
        {fresh ? (
          <small>
            <ShieldCheck size={15} />
            仅负责人最终验收
          </small>
        ) : (
          <button
            className="kb-remove-share"
            disabled={busy}
            onClick={() =>
              removing
                ? run(async () => {
                    await rpc('removeShare', { shareId: entry.id, revision: v.revision });
                    close();
                  })
                : remove(true)
            }
          >
            <Trash2 size={14} />
            {removing ? '确认移除' : '移除'}
          </button>
        )}
        <button onClick={removing ? () => remove(false) : close}>取消</button>
        <button
          className="kb-major"
          disabled={
            removing ||
            busy ||
            (!!v.enabled &&
              (!ready ||
                !caps ||
                (!!runtimePermission && !mode) ||
                (v.additionalDirs?.length > 0 && !caps.multiProject) ||
                !caps.models.some((m) => m.id === v.model) ||
                !caps.sessionOnly ||
                missingSkill ||
                (!v.defaults.length && !v.members.some((m) => m.allow.length))))
          }
          onClick={save}
        >
          {!v.enabled ? '停止共享' : fresh ? '添加并启用' : '保存设置'}
        </button>
      </footer>
    </>
  );
}

import { agentProfile, projectOptions } from '@agento/core/agent-profiles';
import { AgentDevice, Projects } from './workspace.jsx';
import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, ShieldCheck, Bot, RefreshCw } from 'lucide-react';
import { BotSetup } from './bot.jsx';
import { botReplies } from './permissions.mjs';
const permissions = {
  chat: '与 Agent 对话',
  create: '创建任务',
  assign: '指派 Agent',
  execute: '执行任务',
  check: '勾选检查项',
};
function Rights({ allow, change, worktree }) {
  return (
    <div className="kb-perms">
      {Object.entries(permissions).map(([k, name]) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={allow.includes(k)}
            disabled={k === 'execute' && !worktree && !allow.includes(k)}
            onChange={(e) => change(e.target.checked ? [...allow, k] : allow.filter((x) => x !== k))}
          />
          {name}
        </label>
      ))}
    </div>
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
    sessionOnly: !entry.config.account,
    defaults: entry.config.account ? [] : ['chat'],
    semantic: !entry.config.account,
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
  const execute = v.defaults.includes('execute') || v.members.some((m) => m.allow.includes('execute'));
  const legacy = agentProfile(device).share;
  const modes = caps?.permissions || [];
  const runtimePermission = v.runtimePermission ?? (fresh ? caps?.preferredPermission : '') ?? '';
  const mode = modes.find((item) => item.id === runtimePermission);
  const modeName = (id) => modes.find((item) => item.id === id)?.name || id;
  const unrestricted = ['full-access', 'auto', 'bypassPermissions'].includes(runtimePermission);
  const member = (i, x) => patch({ members: v.members.map((m, j) => (j === i ? { ...m, ...x } : m)) });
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
        sessionOnly: !!caps?.sessionOnly && (!worktree || v.sessionOnly),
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
          <div className="kb-line kb-source-heading">
            <h3>运行环境</h3>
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
          <small>每位成员的私聊和各群对话分别保存上下文。发送「新对话」可重新开始。</small>
          {caps &&
            (caps.sessionOnly ? (
              worktree ? (
                <Toggle
                  label="聊天时使用独立工作目录"
                  hint="默认读取所选目录。开启后，为每个项目分别创建独立 worktree。所有项目都需要是 Git 仓库。"
                  value={!v.sessionOnly}
                  onChange={(on) => patch({ sessionOnly: !on })}
                />
              ) : (
                <small role={execute ? 'alert' : undefined}>
                  在所选目录中独立聊天。设备未提供新建工作目录能力，
                  {execute ? '请取消全局和个人例外中的执行权限。' : '仅执行任务不可用。'}
                </small>
              )
            ) : (
              !worktree && <small role="alert">更新 Agento 连接至 0.4.100 即可在当前目录独立聊天。</small>
            ))}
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
          <h3>功能权限</h3>
          <div className="kb-members">
            <div>
              <b>全局权限</b>
              <small>
                {v.defaults.length
                  ? '适用于所有可联系此机器人的人，个人例外除外。'
                  : '仅允许下方单独授权的成员使用。'}
              </small>
              <Rights allow={v.defaults} change={(defaults) => patch({ defaults })} worktree={worktree} />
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
                  <Rights allow={m.allow} change={(allow) => member(i, { allow })} worktree={worktree} />
                  {!m.allow.length && <small>此人不可使用共享 Agent</small>}
                </div>
              ))}
            </div>
          )}
          <small>
            指派、执行还需你在对应任务中放行。执行任务始终另建 worktree。独立目录不限制 Agent
            的系统权限。修改授权会停止跟踪旧对话。
          </small>
          <details>
            <summary>消息与回执</summary>
            <div className="kb-options">
              <Toggle
                label="群内 @ 机器人"
                value={v.groupMentions}
                onChange={(groupMentions) => patch({ groupMentions })}
                hint="在群里或话题里 @ 机器人，卡片会回复到原处。私聊、群聊和不同话题的上下文相互独立。"
              />
              <Toggle
                label="处理表情"
                value={v.reaction}
                onChange={(reaction) => patch({ reaction })}
                hint="收到消息时添加表情，回复后移除。"
              />
              <Toggle
                label="流式回复"
                value={v.stream}
                onChange={(stream) => patch({ stream })}
                hint="群聊和私聊在同一张回复卡片上逐步显示答案。需飞书「创建与更新卡片」权限。"
              />

              <Toggle
                label="语义识别"
                value={v.semantic}
                onChange={(semantic) => patch({ semantic })}
                hint="DSH 默认模型结合最近一轮问答识别委托。明确需求直接进收件箱，其他消息继续沟通。"
              />

              <Toggle
                label="完成后回复原消息"
                value={v.replyDone}
                onChange={(replyDone) => patch({ replyDone })}
                hint="仅对已开启来源关联的任务生效。"
              />
            </div>
          </details>
        </>
      ) : (
        <small>停用将停止此 Agent 的消息监听和回复，保留配置和历史任务。</small>
      )}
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
                (!worktree && (execute || !caps.sessionOnly)) ||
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

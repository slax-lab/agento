import React, { useEffect, useState } from 'react';
import { Users, Plus, Trash2, FolderOpen, ShieldCheck, Send, ChevronRight } from 'lucide-react';
const permissions = {
  chat: '只读沟通',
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

export function Sharing({ data, rpc, run, close, Toggle, settings }) {
  const [v, set] = useState(() => ({
    members: [],
    defaults: data.sharing?.account ? [] : ['chat'],
    semantic: !data.sharing?.account,
    groupMentions: !data.sharing?.account,
    ...data.sharing,
  }));
  const [devices, list] = useState([]),
    [caps, load] = useState(),
    [error, fail] = useState(''),
    [folder, browse] = useState();
  const ready = data.settings.enabled && data.settings.dm;
  const patch = (x) => set((old) => ({ ...old, ...x }));
  const device = devices.find((d) => d.id === v.deviceId);
  const missingSkill = !!(
    caps &&
    v.skill &&
    (caps.skills.filter((s) => s.name === v.skill).length !== 1 ||
      !caps.skills.some((s) => s.name === v.skill && (s.path || '') === (v.path || '')))
  );
  const kimi = device?.provider === 'kimi';
  const pick = (cwd) => {
    patch({ cwd, model: '', skill: '', path: '' });
    browse(null);
    fail('');
    load(null);
  };
  const member = (i, x) => patch({ members: v.members.map((m, j) => (j === i ? { ...m, ...x } : m)) });
  const open = (path) =>
    run(async () =>
      browse(
        await rpc(
          'projectFolders',
          { action: 'projectFolders', deviceId: v.deviceId, path },
          'agent-connect/tools',
        ),
      ),
    );
  useEffect(() => {
    if (!ready) return;
    let valid = true;
    rpc('sharedDevices')
      .then((rows) => {
        if (valid) list(rows);
      })
      .catch((e) => {
        if (valid) fail(e.message);
      });
    return () => {
      valid = false;
    };
  }, [ready, rpc]);
  useEffect(() => {
    if (!device || !v.cwd) return;
    let valid = true;
    rpc('sharedOptions', { deviceId: device.id, cwd: v.cwd })
      .then((x) => {
        if (valid) load(x);
      })
      .catch((e) => {
        if (valid) fail(e.message);
      });
    return () => {
      valid = false;
    };
  }, [device, v.cwd, rpc]);
  const save = () =>
    run(async () => {
      await rpc('sharing', v);
      close();
    });
  return (
    <>
      <h2>
        <Users size={19} />
        共享 Agent{data.status.sharing && <small>{data.status.sharing}</small>}
      </h2>
      {!ready ? (
        <>
          <p>先选择机器人，再配置工作区、Agent 和成员的功能权限。</p>
          <button className="kb-provider feishu" onClick={settings}>
            <span>
              <Send size={20} />
            </span>
            <div>
              <b>配置飞书机器人</b>
              <small>可接收私信和群内 @ 机器人的消息</small>
            </div>
            <ChevronRight size={16} />
          </button>
        </>
      ) : (
        <>
          <div className="kb-line">
            <b>{data.settings.botName || data.settings.profile || 'CLI 默认配置'}</b>
            <button onClick={settings}>管理机器人</button>
          </div>
          <div className="kb-options">
            <Toggle
              label="启用共享 Agent"
              hint="私聊直接回复文字，按下方权限处理请求。"
              value={v.enabled}
              onChange={(enabled) => patch({ enabled })}
            />
            {v.enabled && (
              <Toggle
                label="群内 @ 机器人"
                value={v.groupMentions}
                onChange={(groupMentions) => patch({ groupMentions })}
                hint="仅在被 @ 时用卡片回复，群内可见。私聊与各群的对话和工作区相互独立。需授权机器人接收群内 @、读取原消息和发消息。"
              />
            )}
          </div>
          {v.enabled && (
            <>
              <div className="kb-pair">
                <label>
                  Agent 与设备
                  <select
                    value={v.deviceId || ''}
                    onChange={(e) => {
                      pick('');
                      patch({ deviceId: e.target.value });
                      fail('');
                    }}
                  >
                    <option value="">选择已连接的机器</option>
                    {devices.map((d) => (
                      <option key={d.id} value={d.id} disabled={!d.online || d.reconnecting}>
                        {d.label}
                        {!d.online ? ' · 离线' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  工作区
                  <div className="kb-line">
                    <select disabled={!device} value={v.cwd || ''} onChange={(e) => pick(e.target.value)}>
                      <option value="">选择项目</option>
                      {[...new Set([...(device?.projects || []), v.cwd].filter(Boolean))].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                    {device && !device.local && (
                      <button
                        title="浏览设备目录"
                        aria-label="浏览设备目录"
                        onClick={() => open(v.cwd || undefined)}
                      >
                        <FolderOpen size={16} />
                      </button>
                    )}
                  </div>
                </label>
              </div>
              {folder && (
                <div className="kb-group">
                  <div className="kb-line">
                    <button onClick={() => open(folder.parent || folder.path.replace(/\/[^/]+$/, '') || '/')}>
                      上一级
                    </button>
                    <small>{folder.path}</small>
                    <button disabled={folder.path === '/'} onClick={() => pick(folder.path)}>
                      使用此目录
                    </button>
                  </div>
                  <div className="kb-folders">
                    {folder.folders.map((x) => (
                      <button key={x} onClick={() => open(folder.path.replace(/\/$/, '') + '/' + x)}>
                        {x}
                      </button>
                    ))}
                  </div>
                </div>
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
                    <option value="">
                      {device && v.cwd && !caps && !error ? '正在读取…' : '不使用 Skill'}
                    </option>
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
              {error && <small role="alert">{error}</small>}
              {!error && !devices.length && <small>请在 Agento 中启用 Codex 或 Kimi Code 并连接设备。</small>}
              {caps && !caps.worktree ? (
                <small role="alert">该设备不支持独立 worktree，无法开启共享。请选择其他设备。</small>
              ) : (
                <small>
                  每人首次提问时创建独立 worktree，后续沿用。发送「新对话」或执行任务会另建工作区。
                  {kimi && ' Kimi 使用手动审批。'}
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
              <div className="kb-options">
                <Toggle
                  label="语义识别"
                  value={v.semantic}
                  onChange={(semantic) => patch({ semantic })}
                  hint="仅对可建任务的成员启用。DSH 默认模型读取本条和上一条消息，提问走问答，委托进收件箱，存疑先询问。关闭后用「创建任务 标题」。"
                />
              </div>
              <div className="kb-members">
                <div>
                  <b>全局权限</b>
                  <small>
                    {v.defaults.length
                      ? '适用于所有可联系此机器人的人，个人例外除外。'
                      : '仅允许下方单独授权的成员使用。'}
                  </small>
                  <Rights
                    allow={v.defaults}
                    change={(defaults) => patch({ defaults })}
                    worktree={caps?.worktree}
                  />
                </div>
              </div>
              <div className="kb-line kb-exceptions">
                <b>个人例外</b>
                <button
                  onClick={() =>
                    patch({ members: [...v.members, { name: '', id: '', allow: [...v.defaults] }] })
                  }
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
                      <Rights
                        allow={m.allow}
                        change={(allow) => member(i, { allow })}
                        worktree={caps?.worktree}
                      />
                      {!m.allow.length && <small>此人不可使用共享 Agent</small>}
                    </div>
                  ))}
                </div>
              )}
              <small>
                指派、执行还需你在对应任务中放行。工作区限制写入，仍可能读取其他文件。修改授权会停止跟踪旧对话。
              </small>
            </>
          )}
        </>
      )}
      <footer>
        <small>
          <ShieldCheck size={15} />
          仅负责人最终验收
        </small>
        <button onClick={close}>取消</button>
        <button
          className="kb-major"
          disabled={
            (!ready && !data.sharing?.enabled) ||
            (!!v.enabled &&
              (!ready ||
                !caps ||
                !v.model ||
                !caps.worktree ||
                missingSkill ||
                (!v.defaults.length && !v.members.some((m) => m.allow.length))))
          }
          onClick={save}
        >
          {!v.enabled && data.sharing?.enabled ? '停止共享' : '保存设置'}
        </button>
      </footer>
    </>
  );
}

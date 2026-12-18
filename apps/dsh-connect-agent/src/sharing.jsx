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
    ...data.sharing,
  }));
  const [devices, list] = useState([]),
    [caps, load] = useState(),
    [error, fail] = useState(''),
    [folder, browse] = useState();
  const ready = data.settings.enabled && data.settings.dm;
  const patch = (x) => set((old) => ({ ...old, ...x }));
  const device = devices.find((d) => d.id === v.deviceId);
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
              <small>启用「机器人私信」后再设置功能权限</small>
            </div>
            <ChevronRight size={16} />
          </button>
        </>
      ) : (
        <>
          <div className="kb-options">
            <Toggle
              label="飞书机器人私聊"
              hint={
                '仅限机器人收到的私信 · ' + (data.settings.botName || data.settings.profile || 'CLI 默认配置')
              }
              value={v.enabled}
              onChange={(enabled) => patch({ enabled })}
            />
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
                  Skill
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
                      {device && v.cwd && !caps && !error
                        ? '正在读取…'
                        : caps && !caps.skills.length
                          ? '此工作区没有可用 Skill'
                          : '选择机器上的 Skill'}
                    </option>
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
              <small>
                {caps && !caps.worktree
                  ? '此设备不支持新建 worktree，无法共享执行。'
                  : '每次执行只使用新 worktree，预览和验证由 Skill 决定。'}
                {kimi && ' Kimi 使用手动审批，修改需你确认。'}
              </small>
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
                      ? '适用于所有能私聊此机器人的人，个人例外除外。'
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
                !v.skill ||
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

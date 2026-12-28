import React, { useEffect, useState } from 'react';
import { Check, Copy, Plus, Trash2 } from 'lucide-react';
import { apiExample, maxApiModels, modelIssue } from './api-models.mjs';

function CopyButton({ value, label }) {
  const [feedback, set] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => set(''), 2200);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      set('已复制');
    } catch {
      set('请手动复制');
    }
  }
  return (
    <button aria-label={'复制' + label} title={feedback || '复制' + label} onClick={copy}>
      {feedback === '已复制' ? <Check size={14} /> : <Copy size={14} />}
      {feedback && <span role="status">{feedback}</span>}
    </button>
  );
}

function Address({ label, value }) {
  return (
    <div className="kb-api-address">
      <label>
        {label}
        <input readOnly value={value} onFocus={(e) => e.target.select()} spellCheck={false} />
      </label>
      <CopyButton {...{ value, label }} />
    </div>
  );
}

function Examples({ models }) {
  const [protocol, choose] = useState('openai');
  const [model, select] = useState(models[0].model);
  const [id, setId] = useState('');
  const sample = JSON.stringify(apiExample(protocol, model, id), null, 2);
  return (
    <details className="kb-api-examples">
      <summary>接入示例</summary>
      <small>API Key 填入此凭证。手动请求时设置 Authorization: Bearer &lt;凭证&gt;。</small>
      <div className="kb-pair">
        <label>
          协议
          <select value={protocol} onChange={(e) => choose(e.target.value)}>
            <option value="openai">OpenAI · Chat Completions</option>
            <option value="mcp">MCP · ask</option>
          </select>
        </label>
        <label>
          对外模型名
          <select value={model} onChange={(e) => { select(e.target.value); setId(''); }}>
            {models.map((m) => <option key={m.model}>{m.model}</option>)}
          </select>
        </label>
      </div>
      <label>
        续聊 ID（留空新建对话）
        <input
          value={id}
          maxLength={128}
          onChange={(e) => setId(e.target.value)}
          placeholder={protocol === 'mcp' ? '上次返回的会话 ID' : '上次响应头中的 X-Conversation-Id'}
        />
      </label>
      {protocol === 'openai' && <small>客户端也可回传完整历史。与之前的提问和回答唯一匹配时，自动续聊。</small>}
      <div className="kb-line">
        <small>{protocol === 'mcp' ? '在已初始化的 MCP 客户端调用工具' : 'POST 到 Base URL 下的 /chat/completions'}</small>
        <CopyButton key={sample} value={sample} label="请求体" />
      </div>
      <pre>{sample}</pre>
    </details>
  );
}

function TokenEditor({ initial, shares, shareId, save, close }) {
  const [name, setName] = useState(initial?.name || '');
  const [models, set] = useState(initial?.models || [{ model: 'shared-agent', shareId, allow: ['chat'] }]);
  const issue = modelIssue(models, shares);
  const update = (i, patch) => set(models.map((row, j) => i === j ? { ...row, ...patch } : row));
  const submit = () => save({
    ...(initial ? { op: 'update', id: initial.id } : { op: 'create' }),
    name: name.trim(),
    models: models.map((row) => ({ ...row, model: row.model.trim() })),
  });
  return (
    <div className="kb-api-editor">
      <label>
        调用方名称
        <input placeholder="例如，前端组" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <small>一个凭证可授权多个模型。MCP 默认使用第一个模型，调用时可用 model 指定其他模型。</small>
      {models.map((row, i) => (
        <div className="kb-api-mapping" key={i}>
          <label>
            对外模型名
            <input maxLength={100} spellCheck={false} placeholder="例如，reviewer" value={row.model}
              onChange={(e) => update(i, { model: e.target.value })} />
          </label>
          <label>
            共享 Agent
            <select value={row.shareId} onChange={(e) => update(i, { shareId: e.target.value })}>
              {!shares.some((s) => s.id === row.shareId) && <option disabled value={row.shareId}>已移除，请重选</option>}
              {shares.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.enabled}>
                  {s.name} · {s.enabled ? s.runtimePermission || '原权限' : '已停用'}
                </option>
              ))}
            </select>
          </label>
          <label>
            调用权限
            <select value={row.allow.includes('execute') ? 'execute' : 'chat'}
              onChange={(e) => update(i, { allow: e.target.value === 'execute' ? ['chat', 'execute'] : ['chat'] })}>
              <option value="chat">对话</option>
              <option value="execute">对话和执行</option>
            </select>
          </label>
          {models.length > 1 && (
            <button aria-label={'删除模型 ' + (i + 1)} onClick={() => set(models.filter((_, j) => i !== j))}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      ))}
      {issue && <small role="alert">{issue}</small>}
      <small>对话使用设备的只读、计划或手动审批模式，可用 ask 和 get_result。执行沿用所选 Agent 的运行权限，可在独立工作树内运行命令或修改文件。</small>
      <div className="kb-line">
        <button disabled={models.length >= maxApiModels} onClick={() => set([...models, { model: '', shareId, allow: ['chat'] }])}>
          <Plus size={14} />添加模型
        </button>
        <button onClick={close}>取消</button>
        <button className="kb-major" disabled={!name.trim() || !!issue} onClick={submit}>
          {initial ? '保存并沿用凭证' : '生成凭证'}
        </button>
      </div>
    </div>
  );
}

function RenameModel({ token, from, call, close }) {
  const [value, setValue] = useState(from);
  const model = value.trim();
  const issue = modelIssue(token.models.map((m) => m.model === from ? { ...m, model } : m));
  const save = () => call({ op: 'rename', id: token.id, from, model }, close);
  return (
    <div className="kb-api-editor">
      <label>
        对外模型名
        <input autoFocus maxLength={100} value={value} onFocus={(e) => e.target.select()}
          onChange={(e) => setValue(e.target.value)} spellCheck={false} />
      </label>
      {issue ? <small role="alert">{issue}</small> :
        <small>保存后请在调用端使用新名称。原 KEY、共享 Agent 和权限保持不变。</small>}
      <div className="kb-line">
        <button onClick={close}>取消</button>
        <button className="kb-major" disabled={!!issue || from === model} onClick={save}>保存名称</button>
      </div>
    </div>
  );
}

export function ApiSettings({ state, call, shareId }) {
  const { tokens, shares, enabled } = state;
  const [editing, edit] = useState(null);
  const [revoking, revoke] = useState(null);
  const [issued, show] = useState();
  const [renaming, rename] = useState(null);
  const changing = !!editing || !!issued || !!revoking || !!renaming;
  const save = (input) => call(input, (token) => {
    if (token) show({ name: input.name, token });
    edit(null);
  });
  const editor = (initial) => (
    <TokenEditor {...{ initial, shares, shareId, save }} close={() => edit(null)} />
  );
  return (
    <>
      {enabled && (state.mcp ? (
        <>
          <Address label="OpenAI Base URL" value={state.openai} />
          <Address label="MCP 地址" value={state.mcp} />
        </>
      ) : <small role="alert">请在「Agent 连接 → 手机 App」启用中转后刷新。</small>)}
      <small>中转服务器可读取请求内容。请仅向可信调用方发放凭证。</small>
      <div className="kb-line">
        <b>访问凭证 · {tokens.length}</b>
        <button disabled={changing || tokens.length >= 32} onClick={() => edit('new')}>
          <Plus size={14} />新建凭证
        </button>
      </div>
      {editing === 'new' && editor()}
      {issued && (
        <div className="kb-api-editor">
          <Address label={issued.name + ' 的凭证（只显示这一次，收起前请保存）'} value={issued.token} />
          <button onClick={() => show()}>已保存，隐藏凭证</button>
        </div>
      )}
      {tokens.map((t) => (
        <div className="kb-api-token" key={t.id}>
          <div className="kb-line">
            <b>{t.name}</b>
            {revoking === t.id ? (
              <>
                <button onClick={() => revoke(null)}>取消</button>
                <button onClick={() => call({ op: 'revoke', id: t.id }, () => revoke(null))}>确认吊销</button>
              </>
            ) : (
              <>
                <button disabled={changing} onClick={() => edit(t.id)}>编辑模型和权限</button>
                <button disabled={changing} onClick={() => revoke(t.id)}>吊销</button>
              </>
            )}
          </div>
          {editing === t.id ? editor(t) : (
            <>
              {t.models.map(({ model, shareId, allow }) => {
                if (renaming?.id === t.id && renaming.from === model)
                  return <RenameModel key={model} token={t} from={model} call={call} close={() => rename(null)} />;
                const share = shares.find((s) => s.id === shareId);
                return (
                  <div className="kb-line" key={model}>
                    <code>{model}</code>
                    <CopyButton value={model} label="模型名" />
                    <button disabled={changing} onClick={() => rename({ id: t.id, from: model })}>改名</button>
                    <small role={share?.enabled ? undefined : 'alert'}>
                      → {share ? share.name + (share.enabled ? '' : '（已停用）') : '已移除'} · {allow.includes('execute') ? '对话和执行' : '对话'}
                      {allow.includes('execute') && share?.enabled && share.runtimePermission && ' · ' + share.runtimePermission}
                    </small>
                  </div>
                );
              })}
              {t.lastUsed && <small>最近调用 · {new Date(t.lastUsed).toLocaleString()}</small>}
              <Examples key={JSON.stringify(t.models)} models={t.models} />
            </>
          )}
        </div>
      ))}
      {!!state.audit?.length && (
        <details>
          <summary>最近调用</summary>
          {state.audit.slice(0, 20).map((a, i) => (
            <small key={i} className="kb-api-audit">
              {[new Date(a.at).toLocaleString(), a.caller, a.model, a.kind, a.status, a.seconds + 's', a.text].filter(Boolean).join(' · ')}
            </small>
          ))}
        </details>
      )}
    </>
  );
}

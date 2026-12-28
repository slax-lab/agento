import React, { useEffect, useState } from 'react';
import * as Switch from '@radix-ui/react-switch';
import { Bot, Check, CodeXml, History, Copy, KeyRound, MessageSquare, Pencil, Plus, RefreshCw, ShieldCheck, SlidersHorizontal, Terminal, Trash2 } from 'lucide-react';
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
    <button className="kb-api-copy" aria-label={'复制' + label} title={feedback || '复制' + label} onClick={copy}>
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

function Guide({ state }) {
  const [id, pick] = useState('');
  const token = state.tokens.find((t) => t.id === id) || state.tokens[0];
  return (
    <div className="kb-api-guide">
      {state.enabled && state.mcp ? (
        <>
          <Address label="OpenAI Base URL" value={state.openai} />
          <Address label="MCP 地址" value={state.mcp} />
        </>
      ) : !state.enabled && <p>开启「外部接入」后可复制 OpenAI 和 MCP 地址。</p>}
      {token ? (
        <>
          <label>访问凭证
            <select value={token.id} onChange={(e) => pick(e.target.value)}>
              {state.tokens.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <Examples key={JSON.stringify([token.id, token.models])} models={token.models} />
        </>
      ) : <p>在「模型与权限」中新建凭证，即可查看接入示例。</p>}
    </div>
  );
}

function Examples({ models }) {
  const [protocol, choose] = useState('openai');
  const [model, select] = useState(models[0].model);
  const [id, setId] = useState('');
  const sample = JSON.stringify(apiExample(protocol, model, id), null, 2);
  return (
    <>
      <small>请求头使用 <code>Authorization: Bearer &lt;凭证&gt;</code></small>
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
    </>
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
      <small>每个凭证最多添加 {maxApiModels} 个模型。MCP 默认调用第一个模型。</small>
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
                  {s.name} · {s.enabled ? runtimeNames[s.runtimePermission] || s.runtimePermission || '原权限' : '已停用'}
                </option>
              ))}
            </select>
          </label>
          <label>
            调用权限
            <select value={row.allow.includes('execute') ? 'execute' : 'chat'}
              onChange={(e) => update(i, { allow: e.target.value === 'execute' ? ['chat', 'execute'] : ['chat'] })}>
              <option value="chat">仅对话</option>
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
      <small>中转服务器可读取请求内容。此凭证可调用以上全部模型。「对话和执行」允许在独立工作树中运行命令或修改文件。</small>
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
  const save = (event) => {
    event.preventDefault();
    if (!issue && from !== model) call({ op: 'rename', id: token.id, from, model }, close);
  };
  return (
    <form className="kb-api-rename" onSubmit={save} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        close();
      }
    }}>
      <input autoFocus aria-label="对外模型名" maxLength={100} value={value} onFocus={(e) => e.target.select()}
        onChange={(e) => setValue(e.target.value)} spellCheck={false} />
      <button type="button" onClick={close}>取消</button>
      <button className="kb-major" disabled={!!issue || from === model}>保存名称</button>
      {issue ? <small role="alert">{issue}</small> :
        <small>凭证、共享 Agent 和权限保持不变。请在调用端使用新名称开启对话。</small>}
    </form>
  );
}

const time = (at) => new Date(at).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

const runtimeNames = {
  'read-only': '只读', 'full-access': '完全访问', 'workspace-write': '工作区写入',
  plan: '计划', auto: '自动', manual: '手动审批',
};

function ModelRow({ row, share, blocked, rename }) {
  const execute = row.allow.includes('execute');
  const Glyph = execute ? Terminal : MessageSquare;
  return (
    <div className="kb-route">
      <div className="kb-route-name">
        <code>{row.model}</code>
        <CopyButton value={row.model} label="模型名" />
      </div>
      <div className="kb-route-agent" role={share?.enabled ? undefined : 'alert'}>
        {share ? share.name + (share.enabled ? '' : '（已停用）') : '已移除'}
      </div>
      <div>
        <span className={'kb-grant' + (execute ? ' execute' : '')}>
          <Glyph size={13} />{execute ? '对话和执行' : '仅对话'}
        </span>
        {execute && share?.enabled && share.runtimePermission && <small>运行模式 · {runtimeNames[share.runtimePermission] || share.runtimePermission}</small>}
      </div>
      <button className="kb-rename-action" disabled={blocked} onClick={rename}><Pencil size={13} />改名</button>
    </div>
  );
}

function Models({ state, call, draft, setDraft, openShare }) {
  const { tokens, shares } = state;
  const first = shares.find((s) => s.enabled);
  const close = () => setDraft(null);
  const save = (input) => call(input, (token) =>
    setDraft(token ? { kind: 'issued', name: input.name, token } : null));
  const editing = draft?.kind === 'edit';
  const token = tokens.find((t) => t.id === draft?.id);
  if (editing) {
    return (
      <>
        <b>{token ? '编辑模型和权限' : '新建凭证'}</b>
        <TokenEditor initial={token} shares={shares} shareId={first?.id ?? ''} save={save} close={close} />
      </>
    );
  }
  if (draft?.kind === 'issued') {
    return (
      <div className="kb-api-editor">
        <Address label={draft.name + ' 的凭证（只显示一次，请先保存）'} value={draft.token} />
        <button className="kb-major" onClick={close}>已保存，隐藏凭证</button>
      </div>
    );
  }
  return (
    <>
      <div className="kb-api-bar">
        <b>访问凭证 <span>{tokens.length}</span></b>
        {first ? (
          <button className="kb-major" disabled={!!draft || tokens.length >= 32} onClick={() => setDraft({ kind: 'edit' })}>
            <Plus size={15} />新建凭证
          </button>
        ) : (
          <button className="kb-major" disabled={!!draft} onClick={openShare}>
            <Plus size={15} />添加共享 Agent
          </button>
        )}
      </div>
      {!first && <p>先添加或启用一个共享 Agent，再为调用方分配模型和权限。</p>}
      {first && !tokens.length && <p>为每个调用方创建独立凭证，并选择它能使用的模型。</p>}
      {tokens.map((t) => (
        <section className="kb-credential" key={t.id}>
          <div className="kb-credential-heading">
            <b><KeyRound size={16} />{t.name}</b>
            {t.lastUsed && <small>最近调用 {time(t.lastUsed)}</small>}
            {draft?.kind === 'revoke' && token === t ? (
              <>
                <button onClick={close}>取消</button>
                <button className="kb-revoke" onClick={() => call({ op: 'revoke', id: t.id }, close)}>确认吊销</button>
              </>
            ) : (
              <>
                <button disabled={!!draft} onClick={() => setDraft({ kind: 'edit', id: t.id })}>
                  <SlidersHorizontal size={14} />编辑模型和权限
                </button>
                <button disabled={!!draft} aria-label="吊销" title="吊销凭证" className="kb-revoke"
                  onClick={() => setDraft({ kind: 'revoke', id: t.id })}><Trash2 size={15} /></button>
              </>
            )}
          </div>
          <div className="kb-route kb-route-labels">
            <span>对外模型名</span><span>共享 Agent</span><span>调用权限</span>
          </div>
          {t.models.map((row) => draft?.kind === 'rename' && token === t && row.model === draft.from ? (
            <RenameModel key={row.model} token={t} from={row.model} call={call} close={close} />
          ) : (
            <ModelRow key={row.model} row={row} share={shares.find((s) => s.id === row.shareId)} blocked={!!draft}
              rename={() => setDraft({ kind: 'rename', id: t.id, from: row.model })} />
          ))}
        </section>
      ))}
    </>
  );
}

function Audit({ rows }) {
  if (!rows?.length) return <p>还没有调用记录。</p>;
  return (
    <div className="kb-api-log">
      {rows.map((a, i) => (
        <div className="kb-api-event" key={i}>
          <div><b>{a.model}</b><small>{[a.caller, a.kind].filter(Boolean).join(' · ')}</small></div>
          <span>{a.status} · {a.seconds}s</span>
          <small>{time(a.at)}</small>
          {a.text && <p>{a.text}</p>}
        </div>
      ))}
    </div>
  );
}

const pages = [
  ['agents', ShieldCheck, '模型与权限'],
  ['shares', Bot, '共享 Agent'],
  ['guide', CodeXml, '接入指南'],
  ['audit', History, '调用记录'],
];

export function AgentAccess({ rpc, run, initial, openShare, children }) {
  const [page, setPage] = useState(initial);
  const [state, set] = useState();
  const [draft, setDraft] = useState(null);
  useEffect(() => {
    let active = true;
    rpc('agentApi', { op: 'list' }).then(
      (v) => active && set(v),
      (e) => active && set({ error: e.message || '无法读取外部接入设置' }),
    );
    return () => { active = false; };
  }, [rpc]);
  const call = (input, done) => run(async () => {
    const { token, ...next } = await rpc('agentApi', input);
    set(next);
    done?.(token);
  });
  const missing = state && !state.shares;
  const alert = state?.error || (missing ? '请更新 toagent 后重新打开设置。'
    : state && !state.available ? '请更新 Agento 并连接中转服务器。'
    : state?.enabled && !state.mcp ? '请在「Agent 连接 → 手机 App」启用中转后刷新。' : '');
  return (
    <div className="kb-access">
      <div className="kb-access-heading">
        <h2><Bot size={22} />Agent 接入</h2>
        <label className="kb-toggle" title="控制本机所有共享 Agent 的 OpenAI 和 MCP 接口。中转服务器可读取请求内容。">
          外部接入
          <Switch.Root className="kb-switch" aria-label="外部接入" checked={!!state?.enabled}
            disabled={!state || !!draft || missing || (!state.available && !state.enabled)}
            onCheckedChange={(enabled) => call({ op: 'enable', enabled })}><Switch.Thumb /></Switch.Root>
        </label>
      </div>
      <div className="kb-access-tabs" role="group" aria-label="接入设置">
        {pages.map(([id, Glyph, text]) => (
          <button key={id} aria-pressed={page === id} disabled={!!draft && page !== id} onClick={() => setPage(id)}>
            <Glyph size={15} />{text}
          </button>
        ))}
        <button disabled={!state || !!draft} aria-label="刷新" title="刷新" onClick={() => call({ op: 'list' })}>
          <RefreshCw size={15} />
        </button>
      </div>
      <div className="kb-access-body" key={page}>
        {alert && page !== 'shares' && <small role="alert">{alert}</small>}
        {page === 'shares' ? children : !state ? <p role="status">正在读取接入设置…</p>
          : !missing && (page === 'guide' ? <Guide state={state} />
            : page === 'audit' ? <Audit rows={state.audit} />
              : <Models {...{ state, call, draft, setDraft, openShare }} />)}
      </div>
    </div>
  );
}

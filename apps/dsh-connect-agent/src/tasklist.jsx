import React, { useState, useEffect } from 'react';
import { stages, labels } from './stages.mjs';

export function TaskList({ rpc, account, value, onChange, configure, authorize, browse }) {
  const [lists, setLists] = useState([]),
    [data, setData] = useState(),
    [error, fail] = useState(''),
    [draft, edit] = useState(),
    [busy, wait] = useState(true),
    [revision, reload] = useState(0);
  const list = configure ? value || '' : '';
  useEffect(() => {
    const abort = new AbortController();

    rpc('taskCatalog', { account, list: configure ? list : '' }, undefined, abort.signal)
      .then((result) => {
        if (abort.signal.aborted) return;
        if (configure && list) setData(result);
        else setLists(result);
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) wait(false);
      });
    return () => abort.abort();
  }, [account, list, revision, configure, rpc]);
  const field = data?.fields.find((f) => f.id === draft?.field);
  const save = async () => {
    wait(true);
    fail('');
    try {
      setData(await rpc('taskCatalog', { account, list, mapping: draft }));
      edit(undefined);
    } catch (e) {
      fail(e.message);
    } finally {
      wait(false);
    }
  };
  return (
    <div className="kb-tasklist">
      {!configure && (
        <label>
          飞书任务清单
          <select value={value || ''} onChange={(e) => onChange(e.target.value)} disabled={busy}>
            <option value="">{browse ? '选择要配置的清单' : '个人任务（不加入清单）'}</option>
            {value && !lists.some((x) => x.id === value) && (
              <option disabled value={value}>
                原清单不可用
              </option>
            )}
            {lists.map((x) => (
              <option value={x.id} key={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {configure && !list && <small>选择一个清单，配置看板列与飞书状态的对应关系。</small>}
      {busy && <small role="status">正在连接飞书…</small>}
      {error && (
        <div role="alert">
          {error}{' '}
          <button
            type="button"
            onClick={() => {
              wait(true);
              fail('');
              reload((n) => n + 1);
            }}
          >
            重试
          </button>
          {authorize && (
            <button type="button" onClick={authorize}>
              检查清单读取权限
            </button>
          )}
        </div>
      )}
      {configure && data && !draft && (
        <div>
          <span>
            {data.list.name} ·{' '}
            {data.mapping.field
              ? (data.fields.find((f) => f.id === data.mapping.field)?.name || '字段不可用') +
                ' · 已映射 ' +
                Object.keys(data.mapping.map).length +
                ' 列'
              : '未关联自定义状态'}
          </span>
          <button type="button" onClick={() => edit(data.mapping)}>
            设置状态映射
          </button>
        </div>
      )}
      {draft && (
        <>
          <label>
            清单中的单选字段
            <select value={draft.field || ''} onChange={(e) => edit({ field: e.target.value, map: {} })}>
              <option value="">不关联</option>
              {data.fields.map((f) => (
                <option value={f.id} key={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          {!data.fields.length && <small>这个清单没有可用的单选字段。</small>}
          {field &&
            stages.map((s, i) => (
              <label key={s}>
                {labels[i]}
                <select
                  value={draft.map[s] || ''}
                  onChange={(e) => edit({ ...draft, map: { ...draft.map, [s]: e.target.value } })}
                >
                  <option value="">不映射</option>
                  {field.options.map((o) => (
                    <option
                      key={o.id}
                      value={o.id}
                      disabled={draft.map[s] !== o.id && Object.values(draft.map).includes(o.id)}
                    >
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          <small>保存后适用于此账号下该清单的所有关联任务。仅同步选中的状态，完成勾选独立同步。</small>
          <div>
            <button type="button" disabled={busy} onClick={() => edit(undefined)}>
              取消
            </button>
            <button type="button" disabled={busy} onClick={save}>
              保存清单映射
            </button>
          </div>
        </>
      )}
    </div>
  );
}

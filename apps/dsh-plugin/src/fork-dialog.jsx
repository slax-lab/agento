import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { rpc, useRequest } from './requests.jsx';
import { ProjectPicker } from './project-picker.jsx';
import { brandIcon } from './brand.mjs';

const browse = (deviceId, path, signal) => rpc('tools', { action: 'projectFolders', deviceId, path }, signal);

export function forkChooser(store, sessions) {
  function choose({ sessionId, atSeq, turn }) {
    if (store.getSnapshot()) return Promise.resolve(null);
    return new Promise((resolve) => {
      const choice = {
        point: { sessionId, atSeq, turn },
        finish(result) {
          if (store.getSnapshot() !== choice) return;
          store.set(null);
          if (!result?.id) return resolve(result);
          // The host may acknowledge the import before DSH receives the list event.
          Promise.resolve()
            .then(() => {
              if (!sessions.list.getSnapshot().byId[result.id]) return sessions.refresh();
            })
            .then(
              () => resolve(result),
              () => resolve(result),
            );
        },
      };
      store.set(choice);
    });
  }
  return { store, choose, close: () => store.getSnapshot()?.finish(null) };
}

export function ForkDialog({ store }) {
  const choice = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return choice && createPortal(<Choice {...choice} />, document.body);
}

function Choice({ point, finish }) {
  const dialog = useRef(null);
  const { data, error } = useRequest('tools', { action: 'forkTargets', sessionId: point.sessionId });
  const [id, pick] = useState('');
  const [busy, lock] = useState(false);
  const device = data?.devices.find((d) => d.id === id);
  const icon = data && brandIcon(device?.provider || data.provider);
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  const cancel = () => {
    if (!busy) finish(null);
  };
  return (
    <dialog
      className="ac-rewind ac-fork-dialog"
      aria-label="分叉对话"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) cancel();
      }}
    >
      <div>
        <strong>分叉对话</strong>
        <label>
          目标 Agent
          <span>
            {icon && <img width="16" height="16" alt="" src={icon} />}
            <select aria-label="目标 Agent" disabled={busy} value={id} onChange={(e) => pick(e.target.value)}>
              <option value="">当前 Agent{data?.current && ' · ' + data.current}</option>
              {data?.devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        {device ? (
          <Transfer key={id} {...{ device, point, busy, lock, finish, cancel }} source={data.cwd} />
        ) : (
          <>
            <small>
              {point.atSeq != null || point.turn != null ? '从所选轮次' : '从当前对话'}
              创建原生分叉，原对话保留。
            </small>
            {error && <small role="alert">无法加载其他 Agent。{error}</small>}
            <footer>
              <button onClick={cancel}>取消</button>
              <button className="ac-folder-save" onClick={() => finish()}>
                创建分叉
              </button>
            </footer>
          </>
        )}
      </div>
    </dialog>
  );
}

function Transfer({ device, point, busy, lock, finish, cancel, source }) {
  const { data, error } = useRequest('tools', { action: 'forkPreview', deviceId: device.id, ...point });
  const [projects, list] = useState(device.projects);
  const [cwd, choose] = useState(
    projects.includes(source) ? source : projects.length === 1 ? projects[0] : '',
  );
  const [picker, show] = useState(false);
  const [failure, fail] = useState('');
  const saving = useRef(false);
  const native = device.id === 'dsh',
    cursor = device.provider === 'cursor';
  const folders = !device.local && ['kimi', 'codex'].includes(device.provider);
  useEffect(() => {
    if (!['cursor', 'opencode-web'].includes(device.provider)) return;
    const controller = new AbortController();
    rpc('targets', { action: 'cloudProjects', deviceId: device.id }, controller.signal)
      .then((paths) => {
        if (!controller.signal.aborted) list([...new Set([...device.projects, ...paths])]);
      })
      .catch(() => {}); // Recent paths and manual input are still usable.
    return () => controller.abort();
  }, [device]);
  const path = cursor ? '/' + cwd.trim().replace(/^\//, '') : cwd;
  const valid = cursor ? /^\/[\w-]+\/[\w.-]+$/.test(path) : path.startsWith('/');
  async function create() {
    if (saving.current || !data || !valid) return;
    saving.current = true;
    lock(true);
    fail('');
    try {
      const result = await rpc('tools', {
        action: 'forkTo',
        ...point,
        confirm: point.sessionId,
        deviceId: device.id,
        cwd: path,
        revision: data.revision,
      });
      finish(result);
    } catch (e) {
      fail(e.message);
      saving.current = false;
      lock(false);
    }
  }
  const options = projects.map((p) => (
    <option key={p} value={p}>
      {p}
    </option>
  ));
  return (
    <>
      <label>
        目标项目
        <span>
          {native || folders ? (
            <select
              disabled={busy}
              aria-label="目标项目"
              value={cwd}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">选择项目</option>
              {options}
              {cwd && !projects.includes(cwd) && <option value={cwd}>{cwd}</option>}
            </select>
          ) : (
            <>
              <input
                disabled={busy}
                aria-label="目标项目"
                list="ac-branch-paths"
                value={cwd}
                placeholder={cursor ? 'owner/repo' : '项目绝对路径'}
                onChange={(e) => choose(e.target.value)}
              />
              <datalist id="ac-branch-paths">{options}</datalist>
            </>
          )}
          {folders && (
            <button disabled={busy} onClick={() => show(true)}>
              浏览
            </button>
          )}
        </span>
      </label>
      {picker && (
        <ProjectPicker
          device={device}
          initial={cwd}
          browse={browse}
          cancel={() => show(false)}
          choose={(path) => {
            choose(path);
            show(false);
          }}
        />
      )}
      {data ? (
        <>
          <blockquote>{data.last}</blockquote>
          <small>
            {native
              ? '逐条导入 ' + data.count + ' 条消息。'
              : '将 ' + data.count + ' 条消息合并发送给目标 Agent，请它回复确认，可能产生用量。'}
            仅传递对话文本，不含附件、推理和工具记录。
          </small>
        </>
      ) : (
        !error && <small role="status">正在读取分叉范围…</small>
      )}
      {(error || failure) && <p role="alert">{error || failure}</p>}
      <footer>
        <button disabled={busy} onClick={cancel}>
          取消
        </button>
        <button disabled={!valid || busy || !data} className="ac-folder-save" onClick={create}>
          {busy ? '正在创建…' : '创建分叉'}
        </button>
      </footer>
    </>
  );
}

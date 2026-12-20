import { projectOptions } from '@agento/core/agent-profiles';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { rpc, useRequest } from './requests.jsx';
import { IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives';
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

export function ForkDialog({ store, workspace }) {
  const choice = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return choice && createPortal(<Choice {...choice} workspace={workspace} />, document.body);
}

function Choice({ point, finish, workspace }) {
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
          <Transfer key={id} {...{ device, point, busy, lock, finish, cancel, workspace }} />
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

function Transfer({ device, point, busy, lock, finish, cancel, workspace }) {
  const { data, error } = useRequest('tools', { action: 'forkPreview', deviceId: device.id, ...point });
  const [projects, list] = useState(device.projects);
  const [override, choose] = useState();
  const cwd = override ?? data?.defaultCwd ?? '';
  const [picker, show] = useState(false);
  const [failure, fail] = useState('');
  const saving = useRef(false);
  const native = device.id === 'dsh',
    cursor = device.provider === 'cursor';
  const remoteFolders = !device.local && projectOptions(device).browse;
  const localFolders = device.local && !!workspace.listDirectory;
  const browseLocal = useCallback(
    async (_id, path, signal) => {
      const result = await workspace.listDirectory(path, signal);
      return {
        path: result.path,
        truncated: result.truncated,
        folders: result.entries.map((entry) => entry.name),
        paths: new Map(result.entries.map((entry) => [entry.name, entry.path])),
        parent: result.crumbs.at(-2)?.path,
      };
    },
    [workspace],
  );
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
  const valid = cursor ? /^\/[\w-]+\/[\w.-]+$/.test(path) : path.startsWith('/') && path !== '/';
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
        {remoteFolders || localFolders ? (
          <button
            type="button"
            className="ac-fork-path"
            aria-label="目标项目"
            aria-haspopup="dialog"
            disabled={busy || !data}
            onClick={() => show(true)}
            title={cwd || undefined}
          >
            <IconFolderCloseRegular size={16} />
            <bdi dir="ltr">{cwd || (remoteFolders ? '选择远程文件夹…' : '选择文件夹…')}</bdi>
            <i aria-hidden="true">›</i>
          </button>
        ) : (
          <span>
            <input
              disabled={busy || !data}
              aria-label="目标项目"
              list="ac-branch-paths"
              value={cwd}
              placeholder={cursor ? 'owner/repo' : '项目绝对路径'}
              onChange={(e) => choose(e.target.value)}
            />
            <datalist id="ac-branch-paths">{options}</datalist>
          </span>
        )}
      </label>
      {picker && (
        <ProjectPicker
          device={device}
          initial={cwd}
          browse={remoteFolders ? browse : browseLocal}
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

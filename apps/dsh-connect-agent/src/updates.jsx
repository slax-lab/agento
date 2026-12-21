import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, X } from 'lucide-react';
import { checkUpdates, installUpdates, verifyUpdates } from './updates.mjs';
import css from './updates.css';

const recoveryKey = 'toagent.update-targets';
function recover() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(recoveryKey));
    if (saved?.expires > Date.now() && Array.isArray(saved.targets) && saved.targets.length)
      return saved.targets;
  } catch {
    /* Session storage can be disabled. */
  }
  return false;
}
function remember(rows) {
  try {
    if (!rows) return sessionStorage.removeItem(recoveryKey);
    const targets = rows.filter((r) => r.selected).map(({ name, from, to }) => ({ name, from, to }));
    sessionStorage.setItem(recoveryKey, JSON.stringify({ targets, expires: Date.now() + 600000 }));
  } catch {
    /* A regular update does not depend on storage. */
  }
}

function UpdateDialog({ manager, close, hide, pending }) {
  const ref = useRef(null);
  const life = useRef();
  const [rows, setRows] = useState([]);
  const [phase, setPhase] = useState('checking');
  const [error, warn] = useState('');
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    const controller = (life.current = new AbortController());
    const verify = Array.isArray(pending);
    (verify ? verifyUpdates(manager, pending) : checkUpdates(manager, controller.signal))
      .then((list) => {
        if (!controller.signal.aborted) {
          setRows(list);
          setPhase(verify ? 'done' : 'ready');
          if (verify) remember(null);
        }
      })
      .catch((e) => {
        warn(e.message);
        setPhase('done');
      });
    return () => {
      controller.abort();
      dialog.close();
    };
  }, [manager, pending]);
  const patch = (name, change) =>
    setRows((prev) => prev.map((r) => (r.name === name ? { ...r, ...change } : r)));
  const selected = rows.filter((r) => r.selected).length;
  const running = phase === 'updating';
  async function install() {
    remember(rows);
    setPhase('updating');
    await installUpdates(manager, rows, life.current.signal, patch);
    if (!life.current.signal.aborted) remember(null);
    setPhase('done');
  }
  return (
    <dialog
      ref={ref}
      className="kb-updates"
      aria-label="批量更新插件"
      onCancel={(e) => {
        e.preventDefault();
        if (!running) close();
      }}
    >
      <header>
        <strong>批量更新插件</strong>
        <button aria-label="关闭" disabled={running} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <p role="status">
        {phase === 'checking'
          ? '正在检查已安装插件…'
          : running
            ? '正在逐个更新，请保持此窗口打开。'
            : phase === 'done'
              ? '更新结果 · 请按提示重启或在插件详情中重试。'
              : rows.length
                ? '仅列出兼容的稳定版和检查失败的插件。'
                : '没有可用更新'}
      </p>
      {error && <small>{error}</small>}
      <section>
        {rows.map((row) => (
          <label key={row.name}>
            <input
              type="checkbox"
              checked={!!row.selected}
              disabled={!row.to || phase !== 'ready'}
              onChange={(e) => patch(row.name, { selected: e.target.checked })}
            />
            <span>
              {row.name}
              {row.to && (
                <em>
                  {row.from} → {row.to}
                </em>
              )}
              {row.error && <small>{row.error}</small>}
            </span>
            {row.status && <b>{row.status}</b>}
          </label>
        ))}
      </section>
      <footer>
        <button
          disabled={running}
          onClick={() =>
            hide()
              .then(close)
              .catch((e) => warn(e.message))
          }
          title="可在 Kanban → 数据源中恢复"
        >
          隐藏入口
        </button>
        {(phase === 'ready' && rows.some((r) => r.to)) || running ? (
          <button className="primary" disabled={running || !selected} onClick={install}>
            {running ? '更新中…' : '更新所选 (' + selected + ')'}
          </button>
        ) : (
          <button onClick={close}>{phase === 'checking' ? '取消' : '完成'}</button>
        )}
      </footer>
    </dialog>
  );
}

function PluginUpdates({ manager, rpc }) {
  const [toolbar, target] = useState(null);
  const [visible, show] = useState(false);
  const [open, modal] = useState(recover);
  useEffect(() => {
    let frame,
      mounted,
      revision = 0;
    const refresh = () => {
      if (!mounted) return;
      const current = ++revision;
      rpc('batchUpdate')
        .then((enabled) => {
          if (current === revision) show(enabled);
        })
        .catch(() => {});
    };
    const locate = () => {
      frame = 0;
      const next = document.querySelector('[data-plugin-panel] [data-plugin-toolbar]:not([hidden])');
      if (mounted === next) return;
      mounted = next;
      if (!next) show(false);
      target(next);
      refresh();
    };
    // DSH exposes plugin item and menu slots but no toolbar slot.
    const observer = new MutationObserver((records) => {
      if (frame || (mounted?.isConnected && !mounted.hidden)) return;
      if (
        mounted ||
        records.some(
          (m) =>
            m.attributeName === 'hidden' ||
            [...m.addedNodes].some(
              (n) =>
                n.nodeType === 1 &&
                (n.matches('[data-plugin-toolbar]') || n.querySelector('[data-plugin-toolbar]')),
            ),
        )
      )
        frame = requestAnimationFrame(locate);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    locate();
    window.addEventListener('focus', refresh);
    window.addEventListener('toagent-updates', refresh);
    return () => {
      revision++;
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('toagent-updates', refresh);
    };
  }, [rpc]);
  return (
    <>
      {toolbar &&
        visible &&
        createPortal(
          <button type="button" className="kb-update-open" onClick={() => modal(true)}>
            <ArrowDownToLine size={14} />
            批量更新
          </button>,
          toolbar,
        )}
      {open &&
        createPortal(
          <UpdateDialog
            manager={manager}
            pending={open}
            close={() => {
              remember(null);
              modal(false);
            }}
            hide={async () => {
              await rpc('batchUpdate', { enabled: false });
              show(false);
            }}
          />,
          document.body,
        )}
    </>
  );
}

export function registerUpdates(ctx, rpc) {
  ctx.inject(['remote', 'remote.pluginManager', 'remoteAccess'], (scope) => {
    scope.remoteAccess.whenAccess('pluginManager/updateBundle', function* () {
      const manager = scope.remote.pluginManager;
      yield scope.slots.inject('shell.overlay', () =>
        scope.slots.register(
          {
            name: 'shell.overlay',
            id: 'toagent.batch-update',
          },
          () => <PluginUpdates manager={manager} rpc={rpc} />,
        ),
      );
    });
  });
  return css;
}

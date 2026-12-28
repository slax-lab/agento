import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as Switch from '@radix-ui/react-switch';
import { ArrowDownToLine, Check, CircleAlert, CircleCheck, EyeOff, LoaderCircle, X } from 'lucide-react';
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

// The toolbar and toagent's details can mount independently. Read the host
// setting whenever either appears and notify both after a successful write.
function useVisibility(rpc) {
  const [visible, show] = useState();
  const [error, warn] = useState('');
  useEffect(() => {
    let revision = 0;
    const refresh = (event) => {
      const current = ++revision;
      if (event?.type === 'toagent-updates' && typeof event.detail === 'boolean') {
        show(event.detail);
        warn('');
        return;
      }
      rpc('batchUpdate').then((enabled) => {
        if (current !== revision) return;
        show(enabled);
        warn('');
      }).catch((e) => {
        if (current === revision) warn(e.message);
      });
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('toagent-updates', refresh);
    return () => {
      revision++;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('toagent-updates', refresh);
    };
  }, [rpc]);
  return { visible, error };
}

async function setVisibility(rpc, enabled) {
  const saved = await rpc('batchUpdate', { enabled });
  window.dispatchEvent(new CustomEvent('toagent-updates', { detail: saved }));
}

function UpdateSettings({ rpc }) {
  const { visible, error } = useVisibility(rpc);
  const [saving, save] = useState(false);
  const [failure, warn] = useState('');
  async function change(enabled) {
    save(true);
    warn('');
    try {
      await setVisibility(rpc, enabled);
    } catch (e) {
      warn(e.message);
    } finally {
      save(false);
    }
  }
  return (
    <div className="kb-update-setting">
      <label>
        <span>显示批量更新<small>在插件页顶部检查并更新多个插件。</small></span>
        <Switch.Root
          aria-label="显示批量更新"
          checked={visible === true}
          disabled={saving || visible === undefined}
          onCheckedChange={change}
        >
          <Switch.Thumb />
        </Switch.Root>
      </label>
      {(failure || error) && (
        <small role="alert">
          {failure || error}
          {error && <button type="button" onClick={() => window.dispatchEvent(new Event('toagent-updates'))}>重试</button>}
        </small>
      )}
    </div>
  );
}

function UpdateDialog({ manager, close, hide, pending }) {
  const ref = useRef(null);
  const life = useRef();
  const [rows, setRows] = useState([]);
  const [phase, setPhase] = useState('checking');
  const [attempt, retry] = useState(0);
  const [hiding, setHiding] = useState(false);
  const [error, warn] = useState('');
  const verify = Array.isArray(pending);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    const controller = (life.current = new AbortController());
    (verify ? verifyUpdates(manager, pending) : checkUpdates(manager, controller.signal))
      .then((list) => {
        if (controller.signal.aborted) return;
        setRows(list);
        setPhase(verify ? 'done' : 'ready');
        if (verify) remember(null);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        warn(e.message);
        setPhase('failed');
      });
    return () => {
      controller.abort();
      dialog.close();
    };
  }, [manager, pending, verify, attempt]);

  const patch = (name, change) =>
    setRows((prev) => prev.map((r) => (r.name === name ? { ...r, ...change } : r)));
  const selected = rows.filter((r) => r.selected && r.to);
  const available = rows.filter((r) => r.to).length;
  const failed = rows.filter((r) => r.error).length;
  const checking = phase === 'checking';
  const running = phase === 'updating';
  const ready = phase === 'ready';
  const busy = running || hiding;
  const empty = ready && rows.length === 0;
  const all = selected.length === available;
  const canRetry = phase === 'failed' || (ready && failed > 0);
  function summary() {
    if (checking) return verify ? '正在核对安装版本…' : '正在检查已安装的插件…';
    if (phase === 'failed') return verify ? '无法核对安装版本' : '无法检查更新';
    if (running) return `正在逐个更新，已完成 ${rows.length - selected.length} / ${rows.length}`;
    if (empty) return '没有可用更新';
    if (ready) {
      const updates = available && `${available} 个插件可更新`;
      const errors = failed && `${failed} 个检查失败`;
      return [updates, errors].filter(Boolean).join('，');
    }
    return `已安装 ${rows.length - failed} 个插件` + (failed ? `，${failed} 个未完成` : '');
  }

  async function install() {
    const { signal } = life.current;
    remember(selected);
    setRows(selected);
    setPhase('updating');
    warn('');
    await installUpdates(manager, selected, signal, patch);
    if (signal.aborted) return;
    remember(null);
    setPhase('done');
  }

  async function hideButton() {
    setHiding(true);
    try {
      await hide();
      close();
    } catch (e) {
      warn(e.message);
      setHiding(false);
    }
  }

  function recheck() {
    warn('');
    setRows([]);
    setPhase('checking');
    retry(attempt + 1);
  }

  return (
    <dialog
      ref={ref}
      className="kb-updates"
      aria-label="批量更新插件"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>批量更新插件</h2>
        <button type="button" className="kb-update-close" aria-label="关闭" disabled={busy} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="kb-update-summary">
        <p role="status">
          {(checking || running) && <LoaderCircle className="kb-update-spin" size={15} />}
          {(empty || (phase === 'done' && !failed)) && <CircleCheck size={16} />}
          {summary()}
        </p>
        {ready && available > 1 && (
          <button type="button" disabled={busy} onClick={() => setRows(rows.map((r) => r.to ? { ...r, selected: !all } : r))}>
            {all ? '取消全选' : '全选'}
          </button>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {!!rows.length && (
        <section aria-label="插件版本">
          {rows.map((row) => (
            <label key={row.name}>
              {row.error ? (
                <CircleAlert size={16} />
              ) : ready ? (
                <input
                  type="checkbox"
                  checked={!!row.selected}
                  disabled={busy || !row.to}
                  onChange={(e) => patch(row.name, { selected: e.target.checked })}
                />
              ) : !row.selected ? (
                <Check size={16} />
              ) : row.status ? (
                <LoaderCircle className="kb-update-spin" size={16} />
              ) : <i />}
              <span>
                {row.name}
                {row.to && <em>{row.from} → {row.to}</em>}
                {row.error && <small>{row.error}</small>}
              </span>
              {row.status && <b>{row.status}</b>}
            </label>
          ))}
        </section>
      )}
      <footer>
        <button
          type="button"
          className="kb-update-hide"
          disabled={busy}
          onClick={hideButton}
          title="可在「插件 → 已安装 → toagent」重新显示"
        >
          <EyeOff size={14} />隐藏入口
        </button>
        {canRetry && <button type="button" disabled={busy} onClick={recheck}>重新检查</button>}
        {(ready && available > 0) || running ? (
          <button type="button" className="primary" disabled={busy || !selected.length} onClick={install}>
            {running ? '更新中…' : `更新所选 (${selected.length})`}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={close}>{checking ? '取消' : '完成'}</button>
        )}
      </footer>
    </dialog>
  );
}

function UpdateButton({ rpc, open }) {
  const { visible } = useVisibility(rpc);
  if (!visible) return null;
  return (
    <button type="button" className="kb-update-open" aria-label="批量更新" title="批量更新" onClick={open}>
      <ArrowDownToLine size={14} />
      <span>批量更新</span>
    </button>
  );
}

function PluginUpdates({ manager, rpc }) {
  const [toolbar, target] = useState(null);
  const [open, modal] = useState(recover);
  useEffect(() => {
    let frame, mounted;
    const locate = () => {
      frame = 0;
      const next = document.querySelector('[data-plugin-panel] [data-plugin-toolbar]:not([hidden])');
      if (mounted === next) return;
      mounted = next;
      target(next);
    };
    // DSH exposes a bundle configuration slot but no toolbar slot.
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
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <>
      {toolbar && createPortal(<UpdateButton rpc={rpc} open={() => modal(true)} />, toolbar)}
      {open &&
        createPortal(
          <UpdateDialog
            manager={manager}
            pending={open}
            close={() => {
              remember(null);
              modal(false);
            }}
            hide={() => setVisibility(rpc, false)}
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
      // Keep this owner-only configuration available even when the toolbar
      // button is hidden. The keyed slot belongs to the bundle, not a row.
      yield scope.slots.inject('plugins.bundle.config', () =>
        scope.slots.register(
          { name: 'plugins.bundle.config', key: 'dsh-connect-agent' },
          () => <UpdateSettings rpc={rpc} />,
        ),
      );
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

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { accountLabel, needsQuotaRead, resetLabel } from './balance.mjs';
import { brandIcon } from './brand.mjs';
import { useRequest } from './requests.jsx';

// Read the runtime snapshot immediately. The runtime coalesces simultaneous
// requests and applies its per-device cooldown, even across menu remounts.
export function useQuota() {
  const query = useRequest('quota', {});
  const checked = useRef(false);
  useEffect(() => {
    if (!query.data || checked.current) return;
    checked.current = true;
    if (needsQuotaRead(query.data.rows)) void query.load({ ifStale: true });
  }, [query]);
  return query;
}

const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
function Account({ row, name, busy }) {
  const icon = brandIcon(row.provider);
  const account = row.accountName || row.deviceName;
  const available = row.windows.length || row.balances.length;
  return (
    <section className="acb-account" aria-label={name}>
      <div className="acb-identity">
        {icon && <img width="16" height="16" alt="" src={icon} />}
        <strong>{name}</strong>
        <span title={account}>{accountLabel(account)}</span>
        {row.plan && <span className="acb-plan">{row.plan}</span>}
        {available && (row.stale || row.error) ? <span title={row.error}>上次读数</span> : null}
      </div>
      {row.windows.map((w) => (
        <div className="acb-line" key={w.id}>
          <span title={w.label}>{w.label}</span>
          <time dateTime={w.resetsAt}>{resetLabel(w.resetsAt)}</time>
          <b data-low={w.remainingPercent < 20}>{percent.format(w.remainingPercent)}%</b>
        </div>
      ))}
      {row.balances.map((b, i) => (
        <div className="acb-line acb-money" key={i}>
          <span>{b.label}</span>
          <b>{[b.amount, b.currency || b.unit].filter((v) => v != null && v !== '').join(' ')}</b>
        </div>
      ))}
      {!available && (
        <div className="acb-note">{busy ? '读取中…' : row.error || row.note || '暂无额度数据'}</div>
      )}
    </section>
  );
}

function Balance({ names }) {
  const { data, busy, error, load } = useQuota();
  const rows = data?.rows || [];
  const hasWindows = rows.some((r) => r.windows.length);
  return (
    <section data-ac-balance="" aria-label="余额" aria-busy={busy}>
      <div className="acb-line acb-head">
        <div>
          余额
          <button
            type="button"
            aria-label="刷新余额"
            title="刷新余额"
            disabled={busy}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              void load({ refresh: true });
            }}
          >
            <IconRefreshOutlineRegular size={13} />
          </button>
        </div>
        {hasWindows && (
          <>
            <span>重置时间</span>
            <span>剩余</span>
          </>
        )}
      </div>
      {error && (
        <div role="alert" className="acb-note">
          {error}
        </div>
      )}
      {!error && !rows.length && <div className="acb-note">{busy || !data ? '读取中…' : '暂无可用额度'}</div>}
      {rows.map((row) => (
        <Account key={row.id} row={row} name={names[row.provider] || row.provider} busy={busy} />
      ))}
    </section>
  );
}

// DSH 0.2 places the account menu in a portal. Match its CSS anchor exactly
// so a concurrent context menu can never receive another account's information.
function AccountMenu({ names }) {
  const [target, setTarget] = useState(null);
  useLayoutEffect(() => {
    let frame, observer;
    const clear = () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
    function launch(event) {
      const button = event.target.closest?.('button[data-signed-out][aria-haspopup="menu"]');
      if (!button || button.getAttribute('aria-expanded') === 'true') return;
      clear();
      let tries = 0;
      function attach() {
        if (!button.isConnected || button.getAttribute('aria-expanded') !== 'true') return;
        const name = button.parentElement?.style.anchorName;
        const menu =
          name &&
          [...document.querySelectorAll('[role="menu"]')].find((m) => m.style.positionAnchor === name);
        const viewport = menu && menu.querySelector(':scope > [role="presentation"]');
        if (!viewport) {
          if (++tries < 6) frame = requestAnimationFrame(attach);
          return;
        }
        setTarget(viewport);
        observer = new MutationObserver(() => {
          if (button.getAttribute('aria-expanded') === 'true' && viewport.isConnected) return;
          clear();
          setTarget(null);
        });
        observer.observe(button, { attributes: true, attributeFilter: ['aria-expanded'] });
        observer.observe(menu.parentElement, { childList: true });
      }
      frame = requestAnimationFrame(attach);
    }
    document.addEventListener('click', launch, true);
    return () => {
      clear();
      document.removeEventListener('click', launch, true);
    };
  }, []);
  return target && createPortal(<Balance names={names} />, target);
}

export function registerBalance(ctx, names) {
  const slot = 'shell.overlay';
  ctx.slots.inject(slot, () =>
    ctx.slots.register({ name: slot, id: 'agent-connect.balance' }, () => <AccountMenu names={names} />),
  );
}

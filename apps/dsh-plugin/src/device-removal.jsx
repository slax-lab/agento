import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { rpc } from './requests.jsx';
import { remoteName } from './remote-connections.mjs';

export function RemoveDevice({ device, close, refresh }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  async function remove() {
    setBusy(true);
    try {
      await rpc('connections', { action: 'removeDevice', deviceId: device.id, confirm: device.id });
      refresh?.({}, true);
      close();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return createPortal(
    <dialog ref={ref} className="ac-rewind" aria-label="移除离线设备"
      onCancel={e => busy ? e.preventDefault() : close()}
      onClick={e => { e.stopPropagation(); if (!busy && e.target === ref.current) close(); }}>
      <div>
        <strong>移除 {remoteName(device.provider)} 设备「{device.name}」？</strong>
        <p>这台设备的对话将从列表中移除。远端记录和配对会保留，可在「Agento 连接」中恢复，重新同步后显示对话。</p>
        {error && <p className="ac-alert" role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>取消</button>
          <button type="button" className="ac-rewind-confirm" disabled={busy} onClick={remove}>{busy ? '移除中…' : '移除'}</button>
        </footer>
      </div>
    </dialog>, document.body);
}

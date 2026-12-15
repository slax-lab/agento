import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { blockComposer, reconnectReason } from './reconnect.mjs';

function Notice({ id, blocks, reason }) {
  useLayoutEffect(() => blockComposer(blocks, id, reason), [id, blocks, reason]);
  return reason ? <div className="ac-reconnect" role="status"><span aria-hidden="true" />{reason}</div> : null;
}

function ChatNotice({ link, ...props }) {
  const reason = useSyncExternalStore(link.subscribe, link.getSnapshot);
  return <Notice {...props} reason={reason} />;
}

function DraftNotice({ draft, ...props }) {
  const { deviceId } = useSyncExternalStore(draft.subscribe, draft.get);
  const [link, setLink] = useState();
  useEffect(() => {
    if (!deviceId || draft.device?.local) return;
    const controller = new AbortController();
    let timer, revision = 0;
    function update(device) {
      if (controller.signal.aborted || device.id !== deviceId) return;
      revision++;
      const reason = reconnectReason(device);
      setLink(previous => previous?.id === deviceId && previous.reason === reason ? previous : { id: deviceId, reason });
      clearTimeout(timer);
      // A new device may have no sessions to deliver status changes yet.
      timer = setTimeout(refresh, reason ? 2500 : 15000);
    }
    async function refresh() {
      const before = revision;
      const device = await draft.readLink(deviceId, controller.signal).catch(() => undefined);
      if (controller.signal.aborted || before !== revision) return;
      if (device) update(device);
      else timer = setTimeout(refresh, 2500);
    }
    const stop = draft.watchLink(update);
    void refresh();
    return () => { stop(); controller.abort(); clearTimeout(timer); };
  }, [deviceId, draft]);
  const reason = link?.id === deviceId ? link?.reason : reconnectReason(draft.device);
  return <Notice {...props} reason={deviceId && reason} />;
}

export function ReconnectDock(props) {
  if (props.link) return <ChatNotice {...props} />;
  if (props.draft) return <DraftNotice {...props} />;
  return null;
}

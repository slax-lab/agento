import { enabled } from './enhancements.mjs';
import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { blockComposer, reconnectReason } from './reconnect.mjs';

function Notice({ id, blocks, reason }) {
  useLayoutEffect(() => blockComposer(blocks, id, reason), [id, blocks, reason]);
  return reason ? <div className="ac-reconnect" role="status"><span aria-hidden="true" />{reason}</div> : null;
}

function empty(input) {
  const state = input.state.getSnapshot();
  return state.phase === 'plain' && !state.draft && !state.attachmentIds.length &&
    !state.occurrences.length && !state.queue?.length;
}

function Prediction({ input, store }) {
  const suggestion = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [dismissed, dismiss] = useState();
  const available = useSyncExternalStore(input.state.subscribe, () => empty(input));
  if (!available || !suggestion || dismissed === suggestion.turnId) return null;
  const hide = () => dismiss(suggestion.turnId);
  const accept = () => {
    if (store.getSnapshot() !== suggestion || !empty(input)) return;
    if (input.actions.insertText(suggestion.text, input.actions.captureInsertion())) {
      hide();
      input.focus();
    }
  };
  return <div className="ac-prediction">
    <button type="button" title={suggestion.text} onClick={accept}>
      <span aria-hidden="true">↳</span><span>{suggestion.text}</span>
    </button>
    <button type="button" aria-label="忽略建议" onClick={hide}>×</button>
  </div>;
}

function ChatNotice({ chat, composerFacade, state, ...props }) {
  const suggest = useSyncExternalStore(state.subscribe, () => enabled(state.getSnapshot(), 'prediction'));
  const { link } = chat;
  const reason = useSyncExternalStore(link.subscribe, link.getSnapshot);
  // The session-added notification can be lost while DSH reconnects.
  // Only the visible, blocked composer needs a fallback check.
  useEffect(() => {
    if (!reason) return;
    let stopped = false, delay = 1500;
    async function check() {
      await chat.refresh();
      if (stopped || !link.getSnapshot()) return;
      delay = Math.min(8000, delay * 2);
      timer = setTimeout(check, delay);
    }
    let timer = setTimeout(check, delay);
    return () => { stopped = true; clearTimeout(timer); };
  }, [chat, link, reason]);
  return <>
    <Notice {...props} reason={reason} />
    {suggest && !reason && composerFacade && <Prediction key={props.id} store={chat.prediction} input={composerFacade} />}
  </>;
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
  if (props.chat) return <ChatNotice {...props} />;
  if (props.draft) return <DraftNotice {...props} />;
  return null;
}

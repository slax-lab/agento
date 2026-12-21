import { enabled } from './enhancements.mjs';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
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

// Mount only in DSH's empty-editor placeholder. Lexical keeps ownership of
// the editable text, selection and undo stack until Tab accepts the hint.
function InlineSuggestion({ matched: { suggestion, input, store, dismiss } }) {
  const hint = useRef(null);
  useLayoutEffect(() => {
    const editor = input.editor?.getRootElement();
    if (!editor || !editor.parentElement?.contains(hint.current)) return;
    function onKey(event) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
          event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
          editor.hasAttribute('data-composer-composing') || !editor.isContentEditable ||
          editor.getAttribute('aria-expanded') === 'true' || store.getSnapshot() !== suggestion ||
          !empty(input) || !hint.current?.getClientRects().length) return;
      if (event.key !== 'Tab' && event.key !== 'Escape') return;
      if (event.key === 'Tab' && !input.actions.insertText(suggestion.text, input.actions.captureInsertion())) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(suggestion.turnId);
    }
    editor.addEventListener('keydown', onKey, true);
    return () => editor.removeEventListener('keydown', onKey, true);
  }, [input, suggestion, store, dismiss]);
  return <span ref={hint} className="ac-prediction"><span>{suggestion.text}</span><kbd>Tab</kbd></span>;
}

function Prediction({ input, store, state, id, slots }) {
  const suggestion = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [dismissed, dismiss] = useState();
  const available = useSyncExternalStore(input.state.subscribe, () => empty(input));
  const active = useSyncExternalStore(state.subscribe, () => enabled(state.getSnapshot(), suggestion?.option));
  useEffect(() => {
    if (!suggestion || !available || !active || dismissed === suggestion.turnId) return;
    const name = 'conversation.input.placeholder';
    return slots.inject(name, () => slots.register({
      name,
      select: ({ sessionId }) => sessionId === id ? { suggestion, input, store, dismiss } : null,
    }, InlineSuggestion));
  }, [input, store, slots, id, active, suggestion, available, dismissed]);
  return null;
}

function ChatNotice({ chat, composerFacade, state, ...props }) {
  const { link, codexQueue } = chat;
  const queued = useSyncExternalStore(codexQueue.subscribe, codexQueue.getSnapshot);
  const [starting, setStarting] = useState(false);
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
    {!reason && queued && <div className="ac-activity-line" role="status">
      <span>已加入 Codex 队列，{queued.busy ? '等待当前任务结束' : '等待原窗口处理'}</span>
      {!queued.busy && <button type="button" disabled={starting}
        title="原窗口释放对话后，从队列启动第一条消息"
        onClick={async () => {
          setStarting(true);
          try { await chat.startQueued(queued.itemId); } finally { setStarting(false); }
        }}>{starting ? '正在启动…' : '启动队首消息'}</button>}
    </div>}
    {!reason && composerFacade && <Prediction key={props.id} state={state} slots={props.slots} id={props.id} store={chat.prediction} input={composerFacade} />}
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

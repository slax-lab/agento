import type { Item, Turn } from './kimi';
export type DSHHistoryPage = { turns: Turn[]; has_more: boolean; cursor: number; before: number };
// Native DSH stores model-only context in the same journal as user prompts.
// Filter by producer so a real message containing a reminder is preserved.
const injected = new Set(['agent-instructions', 'plugin', 'skill-catalog', 'environment', 'context', 'runtime-context', 'time-context']);
export function dshHistory(snapshot: any): DSHHistoryPage {
  const events = (snapshot.records || []).filter((r: any) => r.type === 'event' && Number.isSafeInteger(r.event?.seq)).map((r: any) => r.event);
  const turns = new Map<string, Turn>();
  let current: number | undefined;
  const add = (number: number, seq: number, item: Item) => {
    const id = 'dsh-turn:' + number;
    let turn = turns.get(id);
    if (!turn) { turn = { turn_id: id, ordinal: number, items: [], status: 'ended' }; turns.set(id, turn); }
    turn.items.push({ ...item, source_seq: seq });
  };
  for (let i = 0; i < events.length; i++) {
    const event = events[i], data = event.data || {};
    if (Number.isSafeInteger(data.turn)) current = data.turn;
    const number = current ?? events.slice(i).find((e: any) => Number.isSafeInteger(e.data?.turn))?.data.turn ?? event.seq;
    if (event.type === 'turn/start' || event.type === 'turn/end') {
      const id = 'dsh-turn:' + number;
      let turn = turns.get(id); if (!turn) { turn = { turn_id: id, ordinal: number, items: [] }; turns.set(id, turn); }
      turn.status = event.type === 'turn/start' ? 'running' : 'ended';
    } else if (event.type === 'user/message') {
      if (injected.has(data.source?.kind)) continue;
      const parts=Array.isArray(data.content)?data.content:[];
      const attachments=parts.filter((c:any)=>c.type==='image' && typeof c.attachment?.attachmentId==='string')
        .map(({attachment:a}:any)=>({kind:'image',file_id:a.attachmentId,name:a.name,size:a.bytes,media_type:a.mediaType}));
      const text = textContent(attachments.length?parts.filter((c:any)=>c.type!=='image'||!c.attachment?.attachmentId):data.content);
      if (text || attachments.length) add(number, event.seq, { item_id: 'dsh-event:' + event.seq, type: 'user_message', text,...(attachments.length&&{attachments}) });
    } else if (event.type === 'assistant/message') {
      const content = data.message?.content || [];
      const reasoning = content.filter((c: any) => c.type === 'reasoning').map((c: any) => c.text || '').join('\n');
      if (reasoning) add(number, event.seq, { item_id: 'dsh-reasoning:' + event.seq, type: 'reasoning', text: reasoning });
      const text = textContent(content);
      if (text) add(number, event.seq, { item_id: 'dsh-event:' + event.seq, type: 'assistant_message', text });
    } else if(event.type==='subagent/catalog' && data.childId && ['one-shot','continuable','unknown'].includes(data.mode)){
      add(number,event.seq,{item_id:'dsh-child:'+data.childId,type:'notification',agent_id:data.childId,
        agent_refs:[{agent_id:data.childId,role:data.label||data.name||'子 Agent'}]});
    } else if (event.type === 'tool/call') {
      add(number, event.seq, { item_id: 'dsh-tool:' + data.callId, type: 'tool_call', name: data.name, input_text: data.arguments, status: 'running' });
    } else if (event.type === 'tool/result') {
      const result = data.message?.content?.find((c: any) => c.type === 'tool-result');
      const callId = result?.toolCallId || data.message?.source?.callId || data.callId;
      const item = [...turns.values()].flatMap(t => t.items).find(item => item.item_id === 'dsh-tool:' + callId);
      const output = typeof data.result === 'string' ? data.result : textContent(result?.content || data.result?.content || data.content) || JSON.stringify(data.result ?? data.output ?? {});
      if (item) { item.output = output; item.status = 'ended'; }
      else add(number, event.seq, { item_id: 'dsh-tool:' + callId, type: 'tool_call', name: data.name || '工具结果', output, status: 'ended' });
    }
  }
  return { turns: [...turns.values()], has_more: snapshot.hasMore === true, cursor: snapshot.cursor, before: events.length ? Math.min(...events.map((e: any) => e.seq)) : 0 };
}
function textContent(content: any): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map(c => c.type === 'text' ? c.text || '' : c.type === 'image' ? '[图片]' : '').filter(Boolean).join('\n') : '';
}

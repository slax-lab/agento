import {embeddedImages} from '@agento/core/media';
import type { Item, Turn } from '@agento/core/kimi';

export function timestamp(value: unknown) {
  const time = typeof value === 'number' ? value * (value < 1e11 ? 1000 : 1) : Date.parse(String(value));
  return new Date(Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? time : 0).toISOString();
}

export function list(value: unknown): any[] {
  if (!Array.isArray(value)) throw Error('该地址没有返回兼容的 Agent 数据，请检查服务版本和地址');
  return value;
}

// OpenCode wraps each message in { info, parts }. Other gateways supply
// flat transcript rows. Preserve native message IDs across snapshot refreshes.
function toolInput(raw:unknown) {
  let input=raw;
  if(typeof raw==='string') {
    try {input=JSON.parse(raw)} catch {return {input_text:raw}}
  }
  if(input==null)return {};
  return {input_text:JSON.stringify(input),...(typeof input==='object' && !Array.isArray(input) && {input})};
}
function toolFailed(raw:unknown){
  if(typeof raw==='string'&&raw.trimStart().startsWith('{')){
    try{raw=JSON.parse(raw)}catch{return false}
  }
  return !!(raw&&typeof raw==='object'&&'is_error' in raw&&raw.is_error===true);
}
export function transcript(messages: unknown, busy: boolean) {
  const turns: Turn[] = [];
  for (const [index, raw] of list(messages).entries()) {
    const m = raw.info || raw;
    const role = m.role || m.type?.replace(/_message$/, '');
    if (!['assistant', 'user', 'tool', 'toolResult'].includes(role)) continue;
    const id = String(m.id ?? m.messageId ?? m.message_id ?? index);
    const when = m.time?.created ?? m.timestamp ?? m.createdAt ?? m.created_at;
    const items: Item[] = [];
    const parts = raw.parts ?? m.content ?? m.text ?? m.context ?? '';
    const calls=Array.isArray(m.tool_calls)?m.tool_calls:[];
    for(const call of calls)if(call?.function)items.push({item_id:call.id||id+':call:'+items.length,type:'tool_call',name:call.function.name,...toolInput(call.function.arguments),status:'ended'});
    const images=embeddedImages({...m,content:parts});
    if(images.length)items.push({type:role==='user'?'user_message':role==='assistant'?'assistant_message':'tool_call',item_id:id+':media',images,text:''});
    if((role==='tool'||role==='toolResult')&&(m.tool_call_id||m.toolCallId)){
      const key=m.tool_call_id||m.toolCallId;
      const existing=turns.at(-1)?.items.find(x=>x.type==='tool_call'&&x.item_id===key);
      if(existing){
        Object.assign(existing,{output:typeof parts==='string'?parts:JSON.stringify(parts),images,status:'ended',outcome:m.isError||m.is_error||toolFailed(parts)?'failed':'completed'});
        continue;
      }
    }
    if(role==='tool'&&!parts)items.push({item_id:id,type:'tool_call',name:m.name||'工具',status:'ended'});
    for (const [i, part] of (Array.isArray(parts) ? parts : [parts]).entries()) {
      if (!part || part.synthetic || part.ignored) continue;
      const item_id = String(part.callID || part.id || id + ':' + i);
      const text = typeof part === 'string' ? part : part.text ?? part.thinking;
      if (role === 'tool' || role === 'toolResult' || ['tool','toolCall','tool_use'].includes(part.type)) {
        const running = ['pending', 'running'].includes(part.state?.status);
        const meta=part.state?.metadata;
        const diff=meta?.filediff;
        const failed=part.state?.status==='error'||m.isError||m.is_error;
        items.push({ item_id, type: 'tool_call',
          ...(meta?.sessionId&&{agent_refs:[{agent_id:meta.sessionId,role:'child',task_id:meta.sessionId}]}),
          ...(!failed&&!running&&diff?.file&&typeof diff.after==='string'&&{acpDiffs:[{path:diff.file,oldText:diff.status==='added'?null:diff.before,newText:diff.after}]}),
          ...(!running&&(part.state?.status||role==='tool'||role==='toolResult')&&{outcome:failed?'failed':'completed'}), name: part.tool || part.name || m.name || m.toolName || '工具',
          ...toolInput(part.state?.input ?? part.arguments ?? part.input),
          output: String(part.state?.output ?? part.state?.error ?? text ?? ''), status: running ? 'running' : 'ended' });
      } else if (typeof text === 'string' && text) {
        items.push({ item_id, text, type: role === 'user' ? 'user_message' :
          ['thinking','reasoning'].includes(part.type) ? 'reasoning' : 'assistant_message',
          ...(when && { created_at: timestamp(when) }) });
      }
    }
    if(raw.info && role==='assistant' && !m.error && typeof m.structured?.requestId==='string'){
      items.push({type:'tool_call',name:'StructuredOutput',item_id:id+':structured',status:'ended',outcome:'completed',...toolInput(m.structured)});
      if(m.structured.action==='answer' && typeof m.structured.answer==='string')
        items.push({type:'assistant_message',item_id:id+':answer',text:m.structured.answer});
    }
    if(Array.isArray(m.summary?.diffs)){
      const changes=m.summary.diffs.filter((d:any)=>typeof d?.file==='string'&&typeof d.after==='string'&&typeof d.before==='string'&&!items.some(i=>i.acpDiffs?.some((x:any)=>x.path===d.file)));
      if(changes.length)items.push({type:'file_change',item_id:id+':diff',status:'ended',outcome:'completed',acpDiffs:changes.map((d:any)=>({path:d.file,oldText:d.status==='added'?null:d.before,newText:d.after}))});
    }
    if (m.error) items.push({item_id: id + ':error', type:'assistant_message', text: String(m.error.data?.message || m.error.name || '请求失败')});
    if (!items.length) continue;
    if (role === 'user' || !turns.length) turns.push({ turn_id: id, ordinal: turns.length, status: 'ended', items: [],
      ...(when && { started_at: timestamp(when) }) });
    const turn=turns.at(-1)!;
    turn.items.push(...items);
    if(role==='assistant' && m.error) turn.outcome='failed';
  }
  if (busy && turns.length) turns.at(-1)!.status = 'running';
  return turns;
}

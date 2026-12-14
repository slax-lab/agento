// The Codex app can emit async questions as agent messages, with replies
// encoded as ordinary user input. They have no JSON-RPC request to resolve.
export function asyncQuestions(turn: any) {
  if (!turn || turn.status !== 'running') return [];
  const rows = [];
  const answered = new Set<string>();
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i];
    if (item.type === 'user_message') {
      const payload = item.text?.match(/<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>/)?.[1];
      if (!payload) break;
      try {
        for (const r of JSON.parse(payload)) answered.add(r.questionItemId);
      } catch { break; }
      continue;
    }
    if (item.delivery !== 'async' || !item.questions?.length || item.type !== 'assistant_message') continue;
    const questions = item.questions.map((q: any, n: number) => ({
      id: JSON.stringify(['request_user_input_async', item.item_id, n]),
      title: q.title,
      options: q.options || [],
      allow_other: true,
    }));
    const pending = questions.filter((q: any) => !answered.has(q.id));
    if (pending.length)
      rows.unshift({
        kind: 'question',
        status: 'pending',
        interaction_id: 'async:' + item.item_id,
        request: { questions: pending, asyncTurn: turn.turn_id },
      });
  }
  return rows;
}

export function asyncReply(request: any, reply: any) {
  const answers = request.questions.map((q: any) => {
    const value = reply.answers?.[q.id];
    return { questionItemId: q.id, question: q.title, answer: value?.option_id ?? value?.text ?? '' };
  });
  return (
    '<send_user_message_question_reply>\n' +
    JSON.stringify(answers).replace(/</g, '\\u003c') +
    '\n</send_user_message_question_reply>'
  );
}

export function questionsFor(request: any) {
  const questions = Array.isArray(request?.questions) ? request.questions : [];
  return questions.map((q: any, i: number) => ({
    id: String(q.id ?? i),
    title: q.question || q.title || q.header || '问题',
    body: q.body,
    multi: Boolean(q.multi_select ?? q.multiSelect),
    secret: Boolean(q.isSecret ?? q.is_secret),
    other: (q.allow_other ?? q.allowOther ?? true) || !q.options?.length,
    placeholder: q.other_label || q.otherLabel || '或自行填写回复',
    options: (Array.isArray(q.options) ? q.options : []).map((o: any) => ({
      id: String(o.id ?? o.label ?? o.title ?? o),
      label: o.label || o.title || String(o),
      description: o.description,
    })),
  }));
}

export function questionReply(request: any, input: any) {
  if (input?.dismissed === true) return { dismissed: true };
  const questions = questionsFor(request);
  if (!questions.length) throw Error('没有可回答的问题');
  const answers: Record<string, unknown> = Object.create(null);
  for (const q of questions) {
    const value = input?.answers?.[q.id];
    const ids = Array.isArray(value?.ids) ? [...new Set<string>(value.ids)] : [];
    const text = typeof value?.text === 'string' ? value.text.trim() : '';
    if (
      ids.some((id) => !q.options.some((o: any) => o.id === id)) ||
      (!q.multi && ids.length + Number(!!text) > 1) ||
      (text && !q.other) ||
      text.length > 32000 ||
      (!text && !ids.length)
    )
      throw Error('请检查问题的选项或填写回复');
    answers[q.id] =
      q.multi && ids.length
        ? text
          ? { kind: 'multiWithOther', option_ids: ids, other_text: text }
          : { kind: 'multi', option_ids: ids }
        : text
          ? { kind: 'other', text }
          : { kind: 'single', option_id: ids[0] };
  }
  return { answers };
}

// Desktop and paired readers can answer the same prompt. Only record successful
// async writes while waiting for the provider's user message to catch up.
export class InteractionState {
  private sending = new Set<string>();
  private replied = new Set<string>();
  constructor(private resolved: (key: string) => void) {}
  pending(key: string, turn: unknown) {
    return asyncQuestions(turn).filter(q => !this.replied.has(JSON.stringify([key, q.interaction_id])));
  }
  async submit(key: string, id: string, isAsync: boolean, send: () => Promise<unknown>) {
    const token = JSON.stringify([key, id]);
    if (this.sending.has(token)) throw Error('正在提交，请勿重复回答');
    if (isAsync && this.replied.has(token)) throw Error('问题已失效');
    this.sending.add(token);
    try {
      const result = await send();
      if (isAsync) {
        this.replied.add(token);
        if (this.replied.size > 512) this.replied.delete(this.replied.values().next().value!);
        this.resolved(key);
      }
      return result;
    } finally {
      this.sending.delete(token);
    }
  }
}

// Rebuild the form from the original prompt. A phone cannot supply question
// titles, turn identifiers or unlisted options to the Codex reply envelope.
export function checkedAsyncReply(request: any, body: any) {
  if (body.dismissed === true) return asyncReply(request, { dismissed: true });
  const answers = Object.create(null);
  for (const q of request.questions) {
    const a = body.answers?.[q.id];
    if (a?.kind === 'single') answers[q.id] = { ids: [a.option_id] };
    else if (a?.kind === 'other') answers[q.id] = { text: a.text };
  }
  return asyncReply(request, questionReply(request, { answers }));
}

// Keep plain text for search and copy, but let conversation views place the
// question in a separate disclosure. Only an entire reply gets this treatment.
export function answeredQuestions(clean = ''): {question:string; answer:string}[] {
  const match = /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/.exec(clean);
  if (!match) return [];
  try {
    const data = JSON.parse(match[1]);
    if (!Array.isArray(data) || data.length > 50 || data.some(q => typeof q?.question !== 'string' || !q.question.trim())) return [];
    return data.map(q => ({
      question:q.question.trim(),
      answer:(typeof q.answer === 'string' && q.answer.trim()) ||
        (Array.isArray(q.answers) && q.answers.filter((a: unknown) => typeof a === 'string').join('、')) || '已跳过',
    }));
  } catch { return []; }
}

export function visibleReplies(clean: string) {
  return clean.replace(/<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>/g,
    (raw, payload) => {
      try {
        const replies = JSON.parse(payload).map((q: any) => [q.question, q.answer || q.answers?.join('、') || '已跳过'].filter(Boolean).join('\n'));
        return replies.join('\n\n') || raw;
      } catch { return raw; }
    }).trim();
}

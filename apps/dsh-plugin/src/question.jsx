import React, { useRef, useState } from 'react';
import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconQuestionOutlineRegular,
  IconEditOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { questionsFor } from './controls';

export default function Question({ pending }) {
  const questions = questionsFor(pending.request);
  const [index, setIndex] = useState(0),
    [answers, setAnswers] = useState({});
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(null);
  const [collapsed, setCollapsed] = useState(false);
  const [files, setFiles] = useState([]);
  const picker = useRef(null);
  const asyncQuestion = !!pending.request.asyncTurn;
  const origin = pending.origin;
  const sending = useRef(false);
  const q = questions[index];
  if (!q) return <div role="alert">没有可显示的问题，请在原客户端查看。</div>;
  const value = answers[q.id] || { ids: [], text: '' };
  const update = (change) => setAnswers({ ...answers, [q.id]: { ...value, ...change } });
  const custom = asyncQuestion && q.options.length > 0;
  const select = (id) => {
    if (!q.multi) setWriting(null);
    update(
      q.multi
        ? { ids: value.ids.includes(id) ? value.ids.filter((i) => i !== id) : [...value.ids, id] }
        : { ids: [id], text: '' },
    );
  };
  const last = index === questions.length - 1;
  const complete = !!(value.ids.length || value.text.trim() || (last && files.length));
  function pick(event) {
    const next = [...files, ...event.target.files];
    event.target.value = '';
    if (
      next.length > 8 ||
      next.some((f) => f.size > 8 * 1024 * 1024) ||
      next.reduce((n, f) => n + f.size, 0) > 12 * 1024 * 1024
    )
      return setError('最多 8 个附件，单个 8 MB，合计 12 MB');
    setFiles(next);
    setError('');
  }
  async function submit(skip) {
    if (sending.current || (!skip && !complete)) return;
    if (!skip && !last) return setIndex(index + 1);
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      if (skip) return await pending.reply({ dismissed: true });
      const parts = [];
      for (const file of files) parts.push(await pending.upload(file));
      const reply =
        value.ids.length || value.text.trim()
          ? answers
          : { ...answers, [q.id]: { ids: [], text: '已附上 ' + files.map((f) => f.name).join('、') } };
      await pending.reply({ answers: reply, ...(parts.length && { files: parts }) });
    } catch (e) {
      setError(e.message);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      className="ac-question"
      data-collapsed={collapsed}
      aria-label="问题"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || busy || collapsed) return;
        if (e.target.tagName !== 'INPUT' && /^[1-9]$/.test(e.key) && q.options[+e.key - 1]) {
          e.preventDefault();
          select(q.options[+e.key - 1].id);
        }
        e.stopPropagation();
      }}
    >
      <div className="ac-question-head">
        <span className="ac-question-label">
          <IconQuestionOutlineRegular size={16} />
          待回答
        </span>
        {questions.length > 1 && (
          <span>
            {index + 1} / {questions.length}
          </span>
        )}
        {collapsed ? (
          <span className="ac-question-short">{q.title}</span>
        ) : (
          origin && (
            <span className="ac-question-origin">
              {origin.agent} · {origin.local ? '本机' : '远程 ' + origin.device}
            </span>
          )
        )}
        {asyncQuestion && (
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? '展开问题' : '收起问题'}
            title={collapsed ? '展开问题' : '收起问题'}
          >
            {collapsed ? (
              <IconChevronUpOutlineRegular size={16} />
            ) : (
              <IconChevronDownOutlineRegular size={16} />
            )}
          </button>
        )}
      </div>
      {!collapsed && (
        <>
          <div className="ac-question-body" key={q.id}>
            <strong>{q.title}</strong>
            {q.multi && <span className="ac-multi">可多选</span>}
            {q.body && q.body !== q.title && <div className="ac-question-note">{q.body}</div>}
            <div className="ac-answers">
              {q.options.map((o, i) => (
                <button
                  type="button"
                  key={o.id}
                  disabled={busy}
                  aria-pressed={value.ids.includes(o.id)}
                  onClick={() => select(o.id)}
                >
                  <kbd aria-hidden="true">
                    {value.ids.includes(o.id) ? <IconCheckOutlineRegular size={14} /> : i + 1}
                  </kbd>
                  <span>
                    {o.label}
                    {o.description && <small>{o.description}</small>}
                  </span>
                </button>
              ))}
            </div>
          </div>
          {files.length > 0 && (
            <div className="ac-question-files">
              {files.map((file, i) => (
                <button
                  type="button"
                  key={i}
                  disabled={busy}
                  onClick={() => setFiles(files.filter((_, j) => i !== j))}
                  aria-label={'移除 ' + file.name}
                >
                  {file.name} ×
                </button>
              ))}
            </div>
          )}
          <div className="ac-question-footer">
            {pending.upload && last && (
              <>
                <input ref={picker} type="file" multiple hidden onChange={pick} />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => picker.current.click()}
                  aria-label="添加附件"
                  title="添加附件"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                  >
                    <path d="m20 11-9 9A6 6 0 0 1 2.5 11.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.9-2.8l8-8" />
                  </svg>
                </button>
              </>
            )}
            {q.other &&
              (custom && writing !== q.id && !value.text ? (
                <button type="button" disabled={busy} onClick={() => setWriting(q.id)}>
                  <IconEditOutlineRegular size={15} />
                  自定义回复
                </button>
              ) : (
                <input
                  autoFocus={custom && writing === q.id}
                  type={q.secret ? 'password' : 'text'}
                  disabled={busy}
                  autoComplete="off"
                  placeholder={
                    q.placeholder === '或自行填写回复' && (custom || !q.options.length)
                      ? '填写回复'
                      : q.placeholder
                  }
                  aria-label="自行填写回复"
                  value={value.text}
                  onChange={(e) => update({ text: e.target.value, ...(!q.multi && { ids: [] }) })}
                  onKeyDown={(e) => {
                    if (custom && !e.nativeEvent.isComposing && e.key === 'Escape' && !value.text)
                      setWriting(null);
                    if (!e.nativeEvent.isComposing && e.key === 'Enter') {
                      e.preventDefault();
                      submit(false);
                    }
                  }}
                />
              ))}
            <div className="ac-question-actions">
              {!!index && (
                <button disabled={busy} onClick={() => setIndex(index - 1)}>
                  上一题
                </button>
              )}
              <button disabled={busy} onClick={() => submit(true)}>
                跳过
              </button>
              <button className="ac-primary" disabled={busy || !complete} onClick={() => submit(false)}>
                {busy ? '提交中…' : last ? '发送' : '下一题'}
              </button>
            </div>
          </div>
          {error && <div role="alert">{error}</div>}
        </>
      )}
    </section>
  );
}

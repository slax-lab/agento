import React, { useEffect, useState, useRef, useCallback } from 'react';
import { ExternalLink, Plus, CheckCircle2 } from 'lucide-react';

export function BotSetup({ rpc, profile, select, pending }) {
  const [rows, list] = useState([]),
    [job, set] = useState(),
    [mode, show] = useState(''),
    [error, fail] = useState(''),
    [bot, verified] = useState(),
    [refresh, reload] = useState(0);
  const app = useRef(),
    secret = useRef(),
    active = useRef();
  const cancel = useCallback((id) => rpc('botCancel', { id }).catch(() => {}), [rpc]);
  const choose = (name, info) => {
    select(name);
    verified(info);
    show('');
    fail('');
  };
  useEffect(() => {
    let live = true;
    rpc('botProfiles')
      .then((data) => {
        if (live) list(data);
      })
      .catch((e) => {
        if (live) fail(e.message);
      });
    return () => {
      live = false;
    };
  }, [refresh, rpc]);
  useEffect(
    () => () => {
      const req = active.current;
      active.current = null;
      if (req?.id) cancel(req.id);
    },
    [cancel],
  );
  const stop = () => {
    const req = active.current;
    active.current = null;
    if (req?.id) cancel(req.id);
    set(null);
    pending(false);
  };
  const start = async (kind) => {
    if (active.current) return;
    const req = (active.current = {});
    pending(true);
    fail('');
    verified(null);
    set({ verifying: kind !== 'quick' });
    try {
      if (kind === 'verify') {
        const info = await rpc('botVerify', { profile });
        if (req === active.current) verified(info);
        return;
      }
      const input = { mode: kind };
      if (kind === 'existing') {
        input.appId = app.current.value.trim();
        input.secret = secret.current.value.trim();
        secret.current.value = '';
      }
      const request = rpc('botStart', input);
      delete input.secret;
      const { id } = await request;
      req.id = id;
      while (active.current === req) {
        const result = await rpc('botState', { id });
        if (active.current !== req) break;
        if (result.error) throw Error(result.error);
        if (result.profile) {
          choose(result.profile, result.bot);
          reload((n) => n + 1);
          return;
        }
        set(result);
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
      cancel(id);
    } catch (e) {
      if (req === active.current) {
        fail(e.message);
      }
    } finally {
      if (req === active.current) stop();
    }
  };
  return (
    <div className="kb-bot">
      <div className="kb-line">
        <b>飞书机器人</b>
        {!job && (
          <button
            onClick={() => {
              fail('');
              reload((n) => n + 1);
            }}
          >
            刷新列表
          </button>
        )}
      </div>
      <div className="kb-line">
        <select
          aria-label="飞书机器人"
          disabled={!!job}
          value={profile}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">CLI 默认配置</option>
          {profile && !rows.some((x) => x.name === profile) && <option value={profile}>{profile}</option>}
          {rows.map((x) => (
            <option key={x.name} value={x.name}>
              {x.name} · {x.appId}
            </option>
          ))}
        </select>
        <button disabled={!!job || !!mode} onClick={() => start('verify')}>
          验证
        </button>
      </div>
      {job ? (
        <div className="kb-line" role="status">
          {job.url ? (
            <a href={job.url} target="_blank" rel="noreferrer">
              前往飞书确认创建 <ExternalLink size={14} />
            </a>
          ) : (
            <small>{job.verifying ? '正在验证机器人…' : '正在获取飞书授权链接…'}</small>
          )}
          <button onClick={stop}>取消</button>
        </div>
      ) : mode === 'existing' ? (
        <>
          <div className="kb-pair">
            <label>
              App ID
              <input autoComplete="off" placeholder="cli_…" ref={app} />
            </label>
            <label>
              App Secret
              <input type="password" autoComplete="new-password" ref={secret} />
            </label>
          </div>
          <small>应用凭据交给本机 lark-cli 保存，看板仅引用配置。</small>
          <div className="kb-line">
            <button onClick={() => show('')}>取消</button>
            <button className="kb-major" onClick={() => start('existing')}>
              添加并验证
            </button>
          </div>
        </>
      ) : (
        <>
          {bot && (
            <small role="status">
              <CheckCircle2 size={14} /> 已验证 {bot.name} · 保存设置后生效
            </small>
          )}
          <div className="kb-bot-actions">
            <button onClick={() => start('quick')}>
              <Plus size={15} />
              飞书快速创建
            </button>
            <button onClick={() => show('existing')}>接入已有机器人</button>
          </div>
        </>
      )}
      {error && (
        <small role="alert">
          {error}{' '}
          <a href="https://github.com/larksuite/cli" target="_blank" rel="noreferrer">
            官方 CLI
          </a>
        </small>
      )}
    </div>
  );
}

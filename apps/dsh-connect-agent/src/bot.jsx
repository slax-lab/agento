import QRCode from 'qrcode';
import React, { useEffect, useState, useRef, useCallback } from 'react';
import { ExternalLink, Plus, CheckCircle2 } from 'lucide-react';

function Authorization({ url, login }) {
  const canvas = useRef();
  const [failed, fail] = useState(false);
  useEffect(() => {
    QRCode.toCanvas(canvas.current, url, { margin: 3, width: 320 }).catch(() => fail(true));
  }, [url]);
  return (
    <div className="kb-auth">
      <canvas hidden={failed} ref={canvas} aria-label={login ? '飞书登录二维码' : '飞书创建应用二维码'} />
      <div>
        <b>{login ? '扫码登录个人收件箱' : '扫码创建飞书应用'}</b>
        <small>飞书扫码后自动继续。</small>
        <a href={url} target="_blank" rel="noreferrer">
          {login ? '在浏览器中授权' : '前往飞书确认创建'} <ExternalLink size={14} />
        </a>
      </div>
    </div>
  );
}

export function BotSetup({
  rpc,
  profile,
  select,
  pending,
  personal,
  inbox,
  onAuthorized,
  onSkip,
  controller,
}) {
  const [rows, list] = useState([]),
    [job, set] = useState(),
    [mode, show] = useState(''),
    [error, fail] = useState(''),
    [bot, verified] = useState(),
    [retry, setRetry] = useState(false),
    [refresh, reload] = useState(0);
  const app = useRef(),
    secret = useRef(),
    active = useRef();
  const cancel = useCallback((id) => rpc('botCancel', { id }).catch(() => {}), [rpc]);
  const choose = (name, info) => {
    select(name);
    setRetry(false);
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
        if (live && !active.current) fail(e.message);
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
  const login = async (req, name, info) => {
    req.login = true;
    setRetry(false);
    set({ login: true });
    const result = await rpc('inboxLogin', { ...inbox, profile: name });
    req.id = result.id;
    if (req !== active.current) {
      if (req.id) cancel(req.id);
      return;
    }
    let state = result;
    while (!state.authorized) {
      if (state.error) throw Error(state.error);
      set({ ...state, login: true });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (req !== active.current) return;
      state = await rpc('botState', { id: req.id });
      if (req !== active.current) return;
    }
    verified({ ...info, authorized: true, userName: state.name });
    onAuthorized?.(name);
    return true;
  };
  const start = async (kind) => {
    if (active.current) return;
    const req = (active.current = {});
    pending(true);
    fail('');
    if (kind !== 'login') verified(null);
    set({ verifying: kind !== 'quick' });
    try {
      if (kind === 'login') return await login(req, profile, bot);
      if (kind === 'verify') {
        const info = await rpc('botVerify', { profile });
        if (req === active.current) {
          verified(info);
          if (inbox) await login(req, profile, info);
        }
        return;
      }
      const input = { mode: kind, personal };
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
          cancel(id);
          req.id = null;
          if (inbox) await login(req, result.profile, result.bot);
          return;
        }
        set(result);
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
      cancel(id);
    } catch (e) {
      if (req === active.current) {
        setRetry(!!req.login);
        fail(e.message);
      }
    } finally {
      if (req === active.current) stop();
    }
  };
  React.useImperativeHandle(controller, () => ({ login: () => start('login') }));
  return (
    <div className="kb-bot">
      <div className="kb-line">
        <b>{personal ? '授权应用' : '飞书机器人'}</b>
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
          aria-label={personal ? '授权应用' : '飞书机器人'}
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
        <button disabled={!!job || !!mode} onClick={() => start(personal ? 'login' : 'verify')}>
          {personal ? '登录飞书' : '验证'}
        </button>
      </div>
      {job ? (
        <div className="kb-auth-box" role="status">
          {job.url ? (
            <Authorization key={job.url} url={job.url} login={job.login} />
          ) : (
            <small>
              {job.verifying ? (job.login ? '正在验证个人账号…' : '正在验证应用…') : '正在获取飞书授权链接…'}
            </small>
          )}
          <button
            onClick={() => {
              if (job.login) onSkip?.();
              stop();
            }}
          >
            {job.login && !personal ? '仅使用机器人' : '取消'}
          </button>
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
              <CheckCircle2 size={14} />{' '}
              {bot.authorized ? '已登录 ' + (bot.userName || '飞书账号') : '已验证 ' + bot.name} ·
              保存设置后生效
            </small>
          )}
          <div className="kb-bot-actions">
            <button onClick={() => start('quick')}>
              <Plus size={15} />
              飞书快速创建
            </button>
            <button onClick={() => show('existing')}>{personal ? '接入已有应用' : '接入已有机器人'}</button>
          </div>
        </>
      )}
      {error && (
        <small role="alert">
          {error}{' '}
          {retry ? (
            <button onClick={() => start('login')}>重新授权</button>
          ) : (
            <a href="https://github.com/larksuite/cli" target="_blank" rel="noreferrer">
              官方 CLI
            </a>
          )}
        </small>
      )}
    </div>
  );
}

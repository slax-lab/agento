import { botChecks } from './bot-checks.mjs';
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

function BotReport({ bot, features }) {
  const rows = botChecks(bot.grants, features).sort((a, b) => Number(a.ok ?? 0.5) - Number(b.ok ?? 0.5));
  const missing = rows.filter((x) => x.ok === false);
  const unknown = rows.filter((x) => x.ok == null).length;
  const needs = missing.filter((x) => x.key !== 'receive' && x.key !== 'monitor');
  const base = bot.brand === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn';
  const app = /^cli_[\w-]+$/.test(bot.appId) && base + '/app/' + bot.appId;
  const url = needs.length
    ? app + '/auth?q=' + needs.map((x) => x.scope).join(',') + '&token_type=tenant'
    : app;
  const summary = bot.grants?.unpublished
    ? '应用尚未发布'
    : [missing.length ? missing.length + ' 项待配置' : '', unknown ? unknown + ' 项未确认' : '']
        .filter(Boolean)
        .join(' · ') || rows.length + ' 项检查通过';
  const attention = missing.length > 0 || unknown > 0;
  return (
    <div className="kb-bot-report" aria-live="polite">
      <small role="status">
        <CheckCircle2 size={14} /> {bot.name} · 身份已验证
      </small>
      {features.shared && features.groupMentions && bot.grants?.monitor === false && (
        <small>机器人可能读不到未 @ 它的群消息。要引用这些消息，需在飞书开通 im:message.group_msg。</small>
      )}
      <details key={summary} open={attention}>
        <summary>{summary}</summary>
        {bot.grants?.unpublished ? (
          <small>请先在飞书发布应用，再重新检查。</small>
        ) : (
          <>
            {rows.map(({ key, title, scope, ok }) => (
              <div key={key} className="kb-check-row">
                <span>{title}</span>
                <small data-missing={ok === false}>
                  {ok == null ? '未确认' : ok ? '通过' : key === 'receive' ? '未订阅' : '缺少权限'}
                </small>
                {ok !== true && <code>{scope}</code>}
              </div>
            ))}
            {missing.some((x) => x.key === 'monitor') && (
              <small>只收取群内 @ 消息时，无需申请读取全部群消息。</small>
            )}
            {missing.some((x) => x.key === 'stream') && (
              <small>流式卡片缺少授权，回复时会尝试编辑普通卡片。</small>
            )}
            {unknown > 0 && <small>无法完整读取已发布版本，请确认应用版本读取权限或稍后重试。</small>}
            {missing.length > 0 && <small>修改权限或事件订阅后，请发布飞书应用并重新检查。</small>}
          </>
        )}
        {attention && app && (
          <a href={url} target="_blank" rel="noreferrer">
            {needs.length ? '前往权限管理' : '前往应用设置'} <ExternalLink size={13} />
          </a>
        )}
      </details>
    </div>
  );
}

export function BotSetup({ locked, features, rpc, profile, select, pending, personal, inbox, controller }) {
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
    if (locked) return;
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
  }, [refresh, rpc, locked]);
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
        {!job && !locked && (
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
        {locked ? (
          <span>{locked}</span>
        ) : (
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
        )}
        <button disabled={!!job || !!mode} onClick={() => start(personal ? 'login' : 'verify')}>
          {personal ? '登录飞书' : bot ? '重新检查' : '检查权限'}
        </button>
      </div>
      {job ? (
        <div className="kb-auth-box" role="status">
          {job.url ? (
            <Authorization key={job.url} url={job.url} login={job.login} />
          ) : (
            <small>
              {job.verifying
                ? job.login
                  ? '正在验证个人账号…'
                  : personal
                    ? '正在验证应用…'
                    : '正在检查机器人身份与权限…'
                : '正在获取飞书授权链接…'}
            </small>
          )}
          <button onClick={() => stop()}>取消</button>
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
              {personal ? '添加并验证' : '添加并检查'}
            </button>
          </div>
        </>
      ) : (
        <>
          {bot &&
            (personal ? (
              <small role="status">
                <CheckCircle2 size={14} />{' '}
                {bot.authorized ? '已登录 ' + (bot.userName || '飞书账号') : '已验证 ' + bot.name} ·
                保存设置后生效
              </small>
            ) : (
              <BotReport bot={bot} features={features} />
            ))}
          {!locked && (
            <div className="kb-bot-actions">
              <button onClick={() => start('quick')}>
                <Plus size={15} />
                飞书快速创建
              </button>
              <button onClick={() => show('existing')}>{personal ? '接入已有应用' : '接入已有机器人'}</button>
            </div>
          )}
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

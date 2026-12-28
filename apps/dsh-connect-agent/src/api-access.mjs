import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { maxApiModels, modelIssue, renamedModels } from './api-models.mjs';

const KEY = 'agentApi';
const AUDIT = 'agentApi/audit';
export const hash = (text) => createHash('sha256').update(text).digest('hex');
const grants = (allow) => Array.isArray(allow) && allow.includes('execute') ? ['chat', 'execute'] : ['chat'];
// v0.1.36 credentials pointed at the default share. Keep their hash and grants.
export const routes = (token) => token.models ?? [{ model: 'shared-agent', shareId: '', allow: grants(token.allow) }];

export const apiSettings = (b) => {
  const v = b.setting(KEY);
  return { enabled: v.enabled === true, tokens: Array.isArray(v.tokens) ? v.tokens : [] };
};

function shares(b) {
  return b.shares().map(({ id, bot, config }) => ({
    id,
    name: config.name || bot.botName || bot.profile || config.label || (id ? '共享 Agent ' + id : '默认共享 Agent'),
    enabled: !!(config.enabled && config.deviceId),
    runtimePermission: config.runtimePermission,
  }));
}

export function listApi(b) {
  const cfg = apiSettings(b);
  return {
    enabled: cfg.enabled,
    shares: shares(b),
    tokens: cfg.tokens.map((t) => ({
      id: t.id, name: t.name, models: routes(t), createdAt: t.createdAt, lastUsed: t.lastUsed,
    })),
    audit: (b.setting(AUDIT).rows || []).slice(-50).reverse(),
  };
}

export function manageApi(b, input) {
  const cfg = apiSettings(b);
  if (input.op === 'enable') b.set(KEY, { ...cfg, enabled: input.enabled === true });
  else if (input.op === 'rename') {
    const token = cfg.tokens.find((t) => t.id === input.id);
    if (!token) throw Error('凭证已吊销，请刷新');
    token.models = renamedModels(routes(token), input.from, input.model);
    delete token.allow;
    b.set(KEY, cfg);
  } else if (input.op === 'create' || input.op === 'update') {
    const name = String(input.name || '').trim().slice(0, 60);
    if (!name) throw Error('请填写调用方名称');
    const rows = input.op === 'create' ? routes(input) : input.models;
    if (!Array.isArray(rows) || !rows.length || rows.length > maxApiModels) throw Error('请配置 1 到 16 个模型');
    const models = rows.map((row) => ({
      model: typeof row?.model === 'string' ? row.model.trim() : '',
      shareId: row?.shareId,
      allow: grants(row?.allow),
    }));
    const issue = modelIssue(models, shares(b));
    if (issue) throw Error(issue);
    if (input.op === 'update') {
      const index = cfg.tokens.findIndex((t) => t.id === input.id);
      if (index < 0) throw Error('凭证已吊销，请刷新');
      const old = cfg.tokens[index];
      cfg.tokens[index] = { id: old.id, hash: old.hash, createdAt: old.createdAt, lastUsed: old.lastUsed, name, models };
      b.set(KEY, cfg);
    } else {
      if (cfg.tokens.length >= 32) throw Error('最多 32 个访问凭证');
      const token = 'tka_' + randomBytes(32).toString('base64url');
      const entry = { id: randomUUID(), name, models, hash: hash(token), createdAt: Date.now() };
      b.set(KEY, { ...cfg, tokens: [...cfg.tokens, entry] });
      return { ...listApi(b), token };
    }
  } else if (input.op === 'revoke') b.set(KEY, { ...cfg, tokens: cfg.tokens.filter((t) => t.id !== input.id) });
  else if (input.op !== 'list') throw Error('未知操作');
  return listApi(b);
}

export function callerOf(b, headers) {
  const cfg = apiSettings(b);
  const m = /^Bearer\s+(tka_[\w-]{43})$/i.exec(headers.authorization || '');
  if (!cfg.enabled || !m) return;
  const want = Buffer.from(hash(m[1]), 'hex');
  return cfg.tokens.find((t) => {
    const have = Buffer.from(t.hash, 'hex');
    return have.length === want.length && timingSafeEqual(have, want);
  });
}

export function markUsed(b, token) {
  const cfg = apiSettings(b);
  b.set(KEY, { ...cfg, tokens: cfg.tokens.map((t) => t.id === token.id ? { ...t, lastUsed: Date.now() } : t) });
}

export function audit(b, row) {
  b.set(AUDIT, { rows: [...(b.setting(AUDIT).rows || []), row].slice(-200) });
}

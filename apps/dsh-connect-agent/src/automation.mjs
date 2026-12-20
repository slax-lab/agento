import { randomUUID } from 'node:crypto';
import { commentAllowed } from './comments.mjs';

import { eligible, sources, sourceOf } from './rule-sources.mjs';
function binding(b, kind, s) {
  if (kind === 'local') return 'local';
  const gh = ['issue', 'pr'].includes(kind);
  const cfg = b.setting(gh ? 'github' : kind === 'group' ? 'feishu' : 'inbox');
  const account = gh ? cfg.id : cfg.account;
  if (!cfg.enabled || !account || (s && (s.account !== account || (!gh && s.profile !== cfg.profile))))
    return;
  if (gh) {
    if (!(kind === 'issue' ? cfg.issues : cfg.reviews) || (s && !cfg.repos.split(', ').includes(s.repo)))
      return;
  } else if (kind === 'group') {
    if (cfg.groupEnabled === false || !cfg.groups?.length || (s && !cfg.groups.some((g) => g.id === s.chat)))
      return;
  } else if (!cfg[{ task: 'tasks', dm: 'privateChats', mention: 'mentions' }[kind]]) return;
  return JSON.stringify([account, cfg.profile]);
}
export function matches(b, c, r) {
  const s = c.source;
  return (
    eligible(c) &&
    r.enabled &&
    r.kind === sourceOf(s) &&
    r.binding === binding(b, r.kind, s) &&
    (!r.scope || r.scope === (s?.repo || s?.creator || s?.sender)) &&
    (!r.keyword || [c.title, c.description].join('\n').toLowerCase().includes(r.keyword.toLowerCase()))
  );
}
export const rules = (b) => b.setting('automation').rules || [];
export function previewRules(b, c) {
  const matched = rules(b).filter(r => matches(b,c,r));
  const first = matched[0];
  return {
    revision: b.revision, id: c.id, linked: !!(c.target?.sessionId || c.automation?.pending),
    matched: matched.map(r => r.id),
    candidates: first?.semantic ? matched.filter(r => r.semantic).map(r => r.id) : first ? [first.id] : [],
  };
}
export function enqueueNew(b, c) {
  const rule = rules(b).find((r) => matches(b, c, r));
  if (!rule) return;
  c.automation = { pending: true, ruleId: rule.id, label: rule.label };
  b.save(c, '命中自动处理规则 · ' + rule.label);
}
function text(v, max = 512) {
  if (v == null) return '';
  if (typeof v !== 'string' || v.length > max) throw Error('配置格式或长度无效');
  return v.trim();
}
function count(v, min, max, fallback) {
  if (v == null) return fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw Error('数值超出可用范围');
  return v;
}
export const limit = (b) => count(b.setting('automation').concurrency, 1, 6, 1);
function target(ctx, v) {
  const deviceId = text(v.deviceId),
    workspaceId = text(v.workspaceId, 4096);
  const cwd = text(deviceId ? v.cwd : ctx.workspaceRegistry.get(workspaceId)?.path, 4096);
  if (!cwd || (deviceId && !cwd.startsWith('/'))) throw Error('请选择工作区');
  if (deviceId && !ctx.get('agentConnect')?.dispatchTask) throw Error('请更新 agento 后再自动派发');
  return {
    deviceId,
    workspaceId,
    cwd,
    label: text(v.label) || 'DSH',
    model: text(v.model),
    provider: text(v.provider),
    preset: text(v.preset),
    additionalDirs: (v.additionalDirs || []).map((x) => text(x, 4096)),
    supplement: text(v.supplement, 6000),
    includeComments: v.includeComments === true,
    reply: v.reply === true,
    semantic: v.semantic === true,
    summarize: v.summarize === true,
    replyStyle: text(v.replyStyle, 500),
    worktree: v.worktree === true,
    retries: count(v.retries, 0, 5, 0),
    minutes: count(v.minutes, 0, 1440, 0),
  };
}
export function configure(ctx, b, v) {
  return b.tx(() => {
    if (v.action === 'moveRule') {
      if (v.revision !== b.revision) throw Error('规则已变更，请刷新');
      const list = rules(b);
      const i = list.findIndex(r => r.id === v.id);
      if (i < 0 || ![-1,1].includes(v.direction) || !list[i+v.direction]) throw Error('无效的优先级');
      list.splice(i+v.direction,0,...list.splice(i,1));
      b.set('automation', {...b.setting('automation'), rules:list});
      return;
    }
    if (v.action === 'setConcurrency') {
      b.set('automation', { ...b.setting('automation'), concurrency: count(v.value, 1, 6, 1) });
      return;
    }
    if (v.action === 'queueOne' || v.action === 'cancelAuto') {
      const c = b.card(v.id, v.rev);
      if (v.action === 'cancelAuto') {
        if (!c.automation?.pending) throw Error('任务已不在队列中');
        delete c.automation;
        b.save(c, '已取消自动处理');
        return;
      }
      if (!eligible(c) || c.target?.sessionId || c.automation?.pending) throw Error('此任务无法自动处理');
      const config = target(ctx, v);
      c.automation = { pending: true, config, label: config.label };
      b.save(c, '已开启单次自动处理 · ' + config.label);
      return;
    }
    let list = rules(b);
    if (v.action === 'addRule') {
      if (list.length >= 50) throw Error('最多设置 50 条规则');
      const kind = text(v.kind);
      if (!Object.hasOwn(sources, kind)) throw Error('请选择来源');
      const key = binding(b, kind);
      if (!key) throw Error('请先开启对应数据源');
      const keyword = text(v.keyword, 180),
        scope = text(v.scope);
      if (kind !== 'local' && !scope) throw Error('请指定可信的发送人、创建人或仓库');
      if (['issue', 'pr'].includes(kind) && !b.setting('github').repos.split(', ').includes(scope))
        throw Error('请选择已监控的仓库');
      list.push({ ...target(ctx, v), id: randomUUID(), kind, keyword, scope, binding: key, enabled: true });
    } else {
      const rule = list.find((r) => r.id === v.id);
      if (!rule) throw Error('规则已删除');
      if (v.action === 'removeRule') list = list.filter((r) => r !== rule);
      else {
        rule.enabled = v.enabled === true;
        if (rule.enabled && binding(b, rule.kind) !== rule.binding) throw Error('数据源已变化，请重新配置');
      }
      if (!rule.enabled || v.action === 'removeRule') {
        for (const row of b.q(
          "SELECT * FROM cards WHERE json_extract(body,'$.automation.pending')=1 AND json_extract(body,'$.automation.ruleId')=?",
          rule.id,
        )) {
          const card = b.read(row);
          delete card.automation;
          b.save(card, '规则已停用，取消排队');
        }
      }
    }
    b.set('automation', { ...b.setting('automation'), rules: list });
  });
}
export function validate(b, c) {
  const a = c.automation;
  if (!a?.pending || !eligible(c) || c.target?.sessionId) throw Error('任务已关联对话或状态变化');
  if (!a.ruleId) return a.config;
  const rule = rules(b).find((r) => r.id === a.ruleId);
  if (!rule || !matches(b, c, rule)) throw Error('规则或数据源已变化');
  return rule;
}
export function candidates(b, c) {
  const first = validate(b, c);
  return !c.automation.explicit && first.id && first.semantic
    ? rules(b).filter((r) => r.semantic && matches(b, c, r))
    : [first];
}
export function claim(b, c, chosen) {
  const cfg = candidates(b, c).find((x) => x.id === chosen);
  if (!cfg) throw Error('规则已变化，请重新检查');
  c.automation = { label: cfg.label, ruleId: cfg.id };
  if (cfg.reply && c.source?.kind === 'task' && commentAllowed(b.setting('inbox'), c)) c.stageComments = true;
  if (cfg.reply && c.source?.message) c.replySource = true;
}

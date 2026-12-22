import { agentProfile } from '@agento/core/agent-profiles';
// Keep optional presentation independent of transport, approvals and session identity.
export const sections = [
  ['对话', [
    ['rewind', '撤回消息', '在支持的对话中从指定提问重新开始，包括 DSH 本地对话。'],
    ['codexPrediction', 'Codex 输入建议', '本机和远程 Codex。按 Tab 填入，Esc 忽略。主机未提供预测时不显示建议，不额外调用模型。关闭后 Agento 不再请求预测。'],
    ['kimiPrediction', 'Kimi Code 输入建议', '按 Tab 填入，Esc 忽略。关闭后 Agento 不再请求预测。在「Agento 连接」中还可调整 Kimi 主机的预测设置。'],
    ['claudePrediction', 'Claude Code 输入建议', '接收本机 Claude Code 返回的下一句建议，按 Tab 填入。开关从下一次发送生效。'],
    ['autoCompact', '自动压缩上下文', '在打开的对话中，Agent 报告上下文使用达到 85% 后，等当前轮完成再请求原生压缩。关闭后仍可手动压缩。'],
    ['stats', '对话用量与速度', '显示 Agent 返回的用量、上下文和生成速度。'],
    ['timeline', '任务树与定时报告', '显示计划、子 Agent 与后台任务，按 DSH 时间线的报告间隔汇总已有回复，不额外调用模型。'],
    ['activity', '执行进度与后台任务', '在输入框和会话面板显示进度、子 Agent 与后台任务。'],
    ['history', '提问记录与引用', '从侧栏查找并引用之前的消息。'],
  ]],
  ['文件与预览', [
    ['download', '远程文件下载', '在文件菜单、预览和附件旁提供下载或另存为。'],
    ['flowchart', 'Mermaid 流程图', '在对话中显示流程图，可放大或查看源码。关闭后显示原始代码块。'],
    ['preview', 'HTML 预览', '在对话中直接查看 Agent 生成的交互页面。'],
  ]],
  ['侧边栏', [
    ['hideDelegated', '隐藏调度会话', '隐藏 Agent 调度、共享机器人和看板新建的会话。保留原始记录和任务详情，关闭后重新显示。'],
    ['folders', '会话文件夹', '跨分组整理、置顶并同步到手机。关闭后保留文件夹和成员。'],
    ['grouping', '按 Agent 或设备分组', '在 DSH 的视图菜单中增加两种分组方式。'],
    ['icons', 'Agent 图标', '在分组标题或会话名称前显示来源图标。'],
    ['origin', '悬浮显示来源', '鼠标停在会话上时显示设备和 Agent。'],
    ['copyId', '复制远程会话 ID', '复制时使用 Agent 原始 ID。关闭后使用 DSH 的 ID。'],
  ]],
  ['工具与用量', [
    ['dispatch', '远程 Agent 调度', '通过 @Agent 或任务面板派发任务。关闭后不再派发，已启动的任务继续运行。'],
    ['handoff', 'Agent 接手', '允许将对话交给其他 Agent，或分叉到其他 Agent。'],
    ['insights', '上下文洞察', '显示全局和单个对话的上下文分析入口。'],
    ['balance', '账户余额', '在头像菜单中显示各账号的剩余额度。'],
    ['usage', 'Token 用量页面', '在设置里显示用量统计，不影响已有记录。'],
  ]],
];
const defaults = Object.fromEntries(sections.flatMap(([, rows]) => rows.map(([id]) => [id, true])));
export function predictionKey(provider) {
  return agentProfile(typeof provider === 'string' ? {provider} : provider).prediction;
}
export function savedFeatures(features) {
  // Preserve the old combined opt-out on upgrade.
  if (features?.prediction === false) features = { codexPrediction:false, kimiPrediction:false, claudePrediction:false, ...features };
  return Object.fromEntries(Object.entries(features || {}).filter(([key, value]) =>
    Object.hasOwn(defaults, key) && typeof value === 'boolean' && value !== defaults[key]));
}
export function enabled(state, key) {
  return Object.hasOwn(defaults, key) && (state?.features?.[key] ?? defaults[key]) === true;
}
export function configure(state, key, value) {
  if (!Object.hasOwn(defaults, key) || typeof value !== 'boolean') throw Error('无效的功能设置');
  if (enabled(state, key) === value) return state;
  const { features, ...rest } = state;
  const next = savedFeatures({ ...features, [key]: value });
  return Object.keys(next).length ? { ...rest, features: next } : rest;
}
export function visibleView(state) {
  if (state.folderLinks) {
    state = { ...state };
    delete state.folderLinks;
  }
  const hideGroups = !enabled(state, 'grouping') && ['agents', 'devices'].includes(state.mode);
  if (!hideGroups && enabled(state, 'folders')) return state;
  const view = { ...state };
  if (hideGroups) view.mode = 'projects';
  if (!enabled(state, 'folders')) delete view.folders;
  return view;
}
export async function requireFeature(source, key) {
  await source.preferences?.ready;
  if (!enabled(source.preferences?.state, key)) throw Error('该功能已在「Agento 增强」中关闭');
}

// Dispose the whole group of Cordis contributions together. This removes
// commands and tab registrations as well as any subscriptions they own.
export function featureScope(ctx, state, key, install) {
  ctx.effect(() => {
    let active;
    const sync = () => {
      const view = state.getSnapshot();
      if (!view) return;
      if (enabled(view, key)) active ??= ctx.inject([], install);
      else if (active) {
        active.dispose();
        active = undefined;
      }
    };
    sync();
    return state.subscribe(sync);
  });
}

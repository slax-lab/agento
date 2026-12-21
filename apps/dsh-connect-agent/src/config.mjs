import { registerConfig, toggle } from '../../../packages/dsh-config/src/tool.mjs';
import { limit } from './automation.mjs';
import { monitoring, botReplies } from './permissions.mjs';

export function registerBoardConfig(ctx, b, command) {
  const settings = {
    batchUpdate: toggle(
      '在插件页显示批量更新',
      () => !b.setting('interface').hideBatchUpdate,
      (enabled) => command({ action: 'batchUpdate', enabled }),
    ),
    concurrency: {
      label: '看板自动处理并发数',
      options: ['1', '2', '3', '4', '5', '6'],
      read: () => limit(b),
      write: (value) => command({ action: 'setConcurrency', value: Number(value) }),
    },
  };
  // Use the existing source validators, identity checks and listener restarts.
  // A model cannot change the bound account or acquire new write permissions.
  for (const [key, label, source, action] of [
    ['github', 'GitHub 监控', 'github', 'githubSettings'],
    ['inbox', '飞书个人收件箱', 'inbox', 'inboxSettings'],
    ['groups', '飞书群监控', 'feishu', 'settings'],
  ]) {
    settings[key] = toggle(
      label + '（使用已配置的来源和权限）',
      () => (key === 'groups' ? monitoring(b.setting(source)) : !!b.setting(source).enabled),
      (enabled) => {
        const prior = b.setting(source);
        if (settings[key].read() === enabled) return;
        if (
          enabled &&
          !(key === 'github'
            ? prior.repos
            : key === 'groups'
              ? prior.groups?.length
              : prior.tasks || prior.mentions || prior.privateChats)
        )
          throw Error('请先在 Kanban 数据源绑定来源');
        return command({
          ...prior,
          ...(key === 'groups' && { ...botReplies(prior, false), source: 'groups' }),
          action,
          enabled,
        });
      },
    );
  }
  registerConfig(
    ctx,
    'toagent_config',
    'Configure toagent / Kanban plugin updates button, automation concurrency and existing Feishu or GitHub sources.',
    settings,
  );
}

import { remoteBoard } from './remote-board.mjs';
import { registerConfig, toggle } from '../../../packages/dsh-config/src/tool.mjs';
import { limit, rules } from './automation.mjs';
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
  Object.assign(settings, sourceSettings(b, command));
  return registerConfig(
    ctx,
    'toagent_config',
    'Configure toagent / Kanban plugin updates button, automation concurrency and existing Feishu or GitHub sources.',
    settings,
    boardActions(ctx, b, command),
  );
}

// This is deliberately smaller than the authenticated Kanban command handler.
// A computer with automation rights does not get bot profiles or inbox content.
export function boardAutomation(b, command, action, p) {
  if (action.startsWith('board.')) return remoteBoard(b, command, action, p, sourceSettings(b, command));
  if (action === 'rules')
    return {
      revision: b.revision,
      concurrency: limit(b),
      github: { repos: b.setting('github').repos },
      rules: rules(b).map(({ binding: _, ...r }) => r),
    };
  if (
    !['setConcurrency', 'catalog', 'addRule', 'editRule', 'removeRule', 'toggleRule', 'moveRule'].includes(
      action,
    )
  )
    throw Error('未开放此看板操作');
  if (action !== 'catalog' && p.revision !== b.revision) throw Error('看板已变化，请刷新规则后重试');
  return command({ ...p, action });
}

function boardActions(ctx, b, command) {
  const actions = {
    help: { help: '操作说明' },
    hosts: {
      help: '列出已配对电脑',
      run: () => ctx.get('agentConnect')?.manageAutomation?.({ action: 'hosts' }) ?? [],
    },
    shares: {
      help: '查看本机已配置的共享 Agent',
      run: () =>
        b
          .shares()
          .filter((x) => x.config.account)
          .map(({ id, bot, config }) => {
            const { account, binding, instance, ...fields } = config;
            return { ...fields, shareId: id, ...botReplies(bot, true) };
          }),
    },
    botProfiles: { help: '列出已登录的飞书应用', run: () => command({ action: 'botProfiles' }) },
    sharedDevices: {
      help: '查看共享机器人可用设备与工作区',
      run: () => command({ action: 'sharedDevices' }),
    },
    sharedOptions: {
      help: '查看设备模型和技能 deviceId,cwd',
      run: (p) => command({ ...p, action: 'sharedOptions' }),
    },
    sharing: {
      help: '配置共享机器人 shareId (新建填 new),revision,enabled,name,profile,deviceId,cwd,additionalDirs,model,runtimePermission（sharedOptions 返回的权限 ID，新建默认最高，旧配置省略保留原值）,skill,path,prompt,defaults (chat/create/assign/execute/check),members [{id,allow}],groupMentions,directRun（有执行权的成员直接在专属工作树处理）,stream,reaction,feedback,replyDone。提交完整配置',
      write: true,
      run: (p) => {
        if (typeof p.enabled !== 'boolean' || typeof p.shareId !== 'string')
          throw Error('请选择机器人及启用状态');
        return command({ ...p, action: 'sharing' });
      },
    },
    removeShare: {
      help: '移除共享机器人 shareId,revision',
      write: true,
      run: ({ shareId, revision }) => command({ action: 'removeShare', shareId, revision }),
    },
  };
  for (const [action, help] of Object.entries({
    'board.list': '读取看板任务、已绑定来源和共享机器人，支持 offset',
    'board.source': '开关已绑定来源 id,enabled,revision',
    'board.bot': '调整已有共享机器人 id,field (enabled/stream/reaction/groupMentions),enabled,revision',
    'board.review': '验收或退回任务 id,rev,decision (accept/return)',
    'board.reply': '发送完成回执 id,rev,confirm (等于任务 id)',
    rules: '读取规则和 revision',
    catalog: '查看 DSH 工作区与模型',
    targets: '列出 Agent 和项目',
    options: '读取设备模型 deviceId',
    projectFolders: '列出设备目录 deviceId,path',
    setConcurrency: '设置并发数 value (1-6)',
    addRule:
      '新建规则 kind (local/task/dm/group/mention/issue/pr),scope (非本地必须),keyword,workspaceId 或 deviceId+cwd,model,supplement,reply,worktree',
    editRule: '替换规则 id 和完整规则字段',
    toggleRule: '开关规则 id,enabled',
    removeRule: '删除规则 id',
    moveRule: '调整顺序 id,direction (1 或 -1)',
  })) {
    const write = !['board.list', 'rules', 'catalog', 'targets', 'options', 'projectFolders'].includes(
      action,
    );
    actions[action] = {
      help:
        help +
        (write && !action.startsWith('board.') ? '，需 revision' : '') +
        '。可传 peer 指定电脑，默认本机',
      write,
      run: (p) => {
        if (p.peer !== undefined || ['targets', 'options', 'projectFolders'].includes(action)) {
          const api = ctx.get('agentConnect');
          if (!api?.manageAutomation) throw Error('请更新 Agento');
          return api.manageAutomation({ ...p, action });
        }
        return boardAutomation(b, command, action, p);
      },
    };
  }
  return actions;
}

function sourceSettings(b, command) {
  const settings = {};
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
  return settings;
}

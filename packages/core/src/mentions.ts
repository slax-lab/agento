export const agentNames: Record<string, string> = {
  kimi: 'Kimi Code',
  codex: 'Codex',
  'codex-local': 'Codex',
  'kimi-local': 'Kimi Code',
  opencode: 'OpenCode',
  'qwen-local': 'Qwen Code',
  'hermes-local': 'Hermes',
  'opencode-server': 'OpenCode',
  'qwen': 'Qwen Code',
  'hermes': 'Hermes',
  'workbuddy': 'WorkBuddy 云端任务',
  'workbuddy-pc': 'WorkBuddy 电脑助手',
  'openclaw': 'OpenClaw',
  'ahp': 'Microsoft AHP',
  claude: 'Claude Code',
  deepseek: 'DSH',
};

export const labels = new Set(['Agent', ...Object.values(agentNames)]);
const aliases = new Map([...labels].map(name => [name.toLowerCase(), name]));
// Keep the short cloud alias for existing conversations. Match the entire
// destination before considering the shorter alias.
aliases.set('workbuddy', agentNames.workbuddy);
const patterns = [...aliases.keys()].sort((a, b) => b.length - a.length)
  .map(name => name === 'workbuddy' ? 'workbuddy(?!\\s*(?:电脑助手|云端任务))' : name.replaceAll(' ', '\\s+'));
const mention = new RegExp('(?:^|[\\s，。！？、：,;；])@(' + patterns.join('|') + ')(?![a-z0-9_.@-])', 'gi');

export function mentionNames(text: string) {
  if (!text?.includes('@')) return [];
  const plain = text.replace(/^`{3}[^\n]*\n[\s\S]*?(?:^`{3}|(?![\s\S]))|^>[^\n]*|`[^`\n]*`/gm, ' ');
  return [...new Set(Array.from(plain.matchAll(mention), m => aliases.get(m[1].toLowerCase().replace(/\s+/g, ' '))!))];
}

// These providers choose the workspace themselves. '/' is the internal
// no-directory value shared with new conversations, never a host path.
const managed = new Set(['workbuddy', 'workbuddy-pc', 'hermes', 'openclaw']);
export const managedWorkspace = (provider: string) => managed.has(provider);
export function dispatchProjects(provider: string, paths: string[]) {
  if (managedWorkspace(provider)) return ['/'];
  return [...new Set(paths.filter(path => path?.startsWith('/') && path !== '/'))].slice(0, 24);
}
export function workspaceLabel(provider: string, cwd: string) {
  return provider === 'workbuddy-pc' ? '继续电脑助手的现有对话' :
    managedWorkspace(provider) ? '由服务管理工作区' : cwd;
}

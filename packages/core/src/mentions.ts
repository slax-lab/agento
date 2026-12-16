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
  'workbuddy': 'WorkBuddy',
  'workbuddy-pc': 'WorkBuddy 电脑助手',
  'openclaw': 'OpenClaw',
  'ahp': 'Microsoft AHP',
  claude: 'Claude Code',
  deepseek: 'DSH',
};

export const labels = new Set(['Agent', ...Object.values(agentNames)]);
const aliases = new Map([...labels].map(name => [name.toLowerCase(), name]));
const mention = new RegExp('(?:^|[\\s，。！？、：,;；])@(' + [...labels].join('|') + ')(?![a-z0-9_.@-])', 'gi');

export function mentionNames(text: string) {
  if (!text?.includes('@')) return [];
  const plain = text.replace(/^`{3}[^\n]*\n[\s\S]*?(?:^`{3}|(?![\s\S]))|^>[^\n]*|`[^`\n]*`/gm, ' ');
  return [...new Set(Array.from(plain.matchAll(mention), m => aliases.get(m[1].toLowerCase())!))];
}

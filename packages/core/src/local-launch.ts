/** Launch customisation for the local stream-protocol Agents. */
export const nativeCLIIDs = ['opencode', 'hermes-local', 'qwen-local'] as const;
export type LocalAgentID = 'codex-local' | 'kimi-local' | 'claude' | typeof nativeCLIIDs[number];
export const localAgentIDs: LocalAgentID[] = ['codex-local', 'kimi-local', 'claude', 'opencode', 'qwen-local', 'hermes-local'];
export const usesNativeCLI = (id: string) => nativeCLIIDs.some(agent => agent === id);

type LaunchProfile = {
  program: string;
  args: string[];
  fullAccess?: string[];
  enabled?: boolean;
  bundled?: string;
};
export const localLaunch: Record<LocalAgentID, LaunchProfile> = {
  'codex-local': {
    program: 'codex', args: ['app-server'], enabled: true,
    bundled: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    fullAccess: ['-c', 'approval_policy="never"', '-c', 'sandbox_mode="danger-full-access"'],
  },
  'kimi-local': { program: 'kimi', args: ['web', '--json', '--port', '0'] },
  opencode: { program: 'opencode', args: ['serve', '--hostname', '127.0.0.1', '--port', '0'] },
  'hermes-local': { program: 'hermes', args: ['-I', '-m', 'tui_gateway.entry'] },
  'qwen-local': {
    program: 'qwen',
    args: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--approval-mode', 'default'],
  },
  claude: {
    program: 'claude',
    args: ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages','--permission-prompt-tool','stdio'],
    fullAccess: ['--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions'],
  },
};

// The app drives these flags itself; replacing them would break the connection.
const reserved: Record<LocalAgentID, string[]> = {
  'kimi-local': ['web', '--host', '--port', '--rc', '--remote-control', '--allow-remote-shutdown', '--dangerous-bypass-auth', '--allowed-host', '--json', 'acp', '--login', '--auto', '--yolo', '-y', '--prompt', '-p', '--session', '-S'],
  'qwen-local': ['--input-format','--output-format','--include-partial-messages','--session-id','--fork-session','--mcp-config','--acp', '--experimental-acp', '--yolo', '-y', '--approval-mode', '--prompt', '-p', '--resume', '--continue'],
  'hermes-local': ['--yolo', '--resume', '--continue'],
  opencode: ['serve','--cors','acp', '--port', '--hostname', '--mdns', '--cwd'],
  'codex-local': ['app-server', '--listen'],
  claude: ['--print', '-p', '--input-format', '--output-format', '--permission-prompt-tool', '--prompt-suggestions', '--session-id', '--resume', '-r', '--continue', '-c', '--fork-session', '--include-partial-messages', '--verbose', '--mcp-config', '--append-system-prompt'],
};

/** Splits a command line the way a POSIX shell would, without expansion. */
export function parseLaunchArgs(text: string): string[] {
  const args: string[] = []; let current = '', quote: '"' | "'" | '' = '', started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") { if (c === "'") quote = ''; else current += c; continue; }
    if (quote === '"') {
      if (c === '"') quote = '';
      else if (c === '\\' && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) current += text[++i];
      else current += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; started = true; continue; }
    if (c === '\\' && i + 1 < text.length) { current += text[++i]; started = true; continue; }
    if (/\s/.test(c)) { if (started) { args.push(current); current = ''; started = false; } continue; }
    current += c; started = true;
  }
  if (quote) throw new Error('启动参数里的引号没有闭合');
  if (started) args.push(current);
  return args;
}

export function reservedLaunchArg(agent: LocalAgentID, args: string[]) {
  return args.find(arg => reserved[agent].includes(arg.split('=')[0]));
}

/** One `KEY=VALUE` per line; blank lines and `#` comments are ignored. */
export function parseEnvironment(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('='); const key = at > 0 ? line.slice(0, at).trim() : '';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('环境变量格式应为 KEY=VALUE，每行一项');
    if (key === 'PATH' || key === 'HOME') throw new Error(`${key} 由 App 管理，不能覆盖`);
    env[key] = line.slice(at + 1);
  }
  return env;
}

export type LocalAgentSettings = { enabled: boolean; path: string; fullAccess: boolean; extraArgs: string[]; environment: Record<string, string> };

export function localAgentSettings(agent: LocalAgentID, input: any, previous: Partial<LocalAgentSettings> = {}): LocalAgentSettings {
  const extraArgs = typeof input.extraArgs === 'string' ? parseLaunchArgs(input.extraArgs) : Array.isArray(input.extraArgs) ? input.extraArgs.map(String) : previous.extraArgs || [];
  const blocked = reservedLaunchArg(agent, extraArgs);
  if (blocked) throw new Error(`${blocked} 由 App 控制，不能写在附加参数里`);
  const environment = typeof input.environment === 'string' ? parseEnvironment(input.environment) : input.environment && typeof input.environment === 'object' ? parseEnvironment(Object.entries(input.environment).map(([k, v]) => `${k}=${v}`).join('\n')) : previous.environment || {};
  return { enabled: input.enabled ?? previous.enabled ?? true, path: typeof input.path === 'string' ? input.path.trim() : previous.path || '', fullAccess: input.fullAccess ?? previous.fullAccess ?? !!localLaunch[agent].fullAccess, extraArgs, environment };
}

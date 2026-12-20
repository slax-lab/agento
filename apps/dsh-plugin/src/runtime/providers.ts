import type { ChatAgent } from '@agento/core/agent';
import { ClaudeClient } from '@agento/core/claude';
import { CodexClient, type CodexIO } from '@agento/core/codex';
import type { Session } from '@agento/core/kimi';
import { cloudProviders, type HubAdapter, type ProviderID } from '@agento/core/hub';
import { shareConversations } from '@agento/transport/workspace';
import { version as pluginVersion } from '../../manifest.json';
import { CloudAgent } from './cloud';
import { localKimi } from './kimi-web';
import { qwenHistory } from './native-local';
import { platform, platformCall } from './platform';
import { localAvailable, processRPC, processTransport } from './process';

type Adapter = ChatAgent & HubAdapter;
type Services = {
  remote: Record<'codex' | 'kimi', Adapter>;
  codexIO: CodexIO;
  desktops: Adapter;
  dsh: Adapter;
  base: ConstructorParameters<typeof CloudAgent>[1] & { uuid(): string };
};

// One instance per activation, shared by DSH, paired readers and Kanban.
// Missing providers are a compile error. Registration never starts a process.
export function registerProviders({ remote, codexIO, desktops, dsh, base }: Services) {
  const cloud = {} as Record<(typeof cloudProviders)[number], CloudAgent>;
  for (const id of cloudProviders) cloud[id] = new CloudAgent(id, base);
  const adapters: Record<ProviderID, Adapter> = {
    ...remote,
    relay: desktops,
    'codex-local': new CodexClient(codexIO, {
      available: () => localAvailable('codex-local'),
      connect: async () => {
        // Only the plugin's private child. Leave the user's Codex config and
        // the remote host's unload policy untouched.
        const rpc = await processRPC('codex-local', undefined, ['-c', 'thread_unload_delay_secs=0']);
        try {
          const init = await rpc.rpc('initialize', {
            clientInfo: { name: 'agent-connect', title: 'Agento', version: pluginVersion },
            capabilities: { experimentalApi: true },
          });
          rpc.codexHome = init?.codexHome;
          rpc.platformOs = init?.platformOs;
          rpc.notify('initialized');
          return rpc;
        } catch (e) {
          rpc.close();
          throw e;
        }
      },
    }),
    deepseek: dsh,
    ...cloud,

    'kimi-local': localKimi(
      () => localAvailable('kimi-local'),
      () => {
        const { local } = platform();
        return { ...local.launch('kimi-local', []), cwd: local.home };
      },
    ),
    opencode: new CloudAgent('opencode-web', base, 'opencode'),
    'hermes-local': new CloudAgent('hermes-web', base, 'hermes-local'),
    'qwen-local': new ClaudeClient({
      qwen: true,
      catalogCwd: () => platform().local.home,
      available: () => localAvailable('qwen-local'),
      process: (cwd, args) => processTransport('qwen-local', cwd, args),
      ...qwenHistory(() => platform().local.home),
      uuid: base.uuid,
    }),
    claude: Object.assign(
      new ClaudeClient({
        catalogCwd: () => platform().local.home,
        rename: true,
        available: () => localAvailable('claude'),
        process: (cwd, args) => processTransport('claude', cwd, args),
        sessions: () => platformCall('claudeSessions'),
        history: (session) => platformCall('claudeHistory', { session }),
        manage: (session, action) => platformCall('claudeManage', { session, action }),
        fork: (session, turn) => platformCall('claudeFork', { session, turn }),
        uuid: base.uuid,
      }),
      {
        archivePage: async () => ({
          items: await platformCall<Session[]>('claudeArchives'),
          has_more: false,
        }),
        unarchive: (_device: string, session: string) => platformCall<Session>('claudeRestore', { session }),
      },
    ),
  };
  for (const client of Object.values(adapters)) shareConversations(client);
  return adapters;
}

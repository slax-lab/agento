// Static protocol shape only. Live server declarations and pairing grants take precedence.
// A relay keeps its own identity for storage and routing. Never use the source
// profile to decide that a path, terminal or credential belongs to this machine.
import type { ProviderID } from './hub';

type Profile = {
  protocol: string;
  partialActivity?: boolean;
  messageTurns?: boolean;
  projects?: 'multiple' | 'named';
  forkPoint?: 'turn' | 'number';
  remoteFolders?: boolean;
  goal?: boolean;
  steerAttachments?: boolean;
  binaryFiles?: boolean;
  sessionCatalog?: boolean;
  projectOptional?: boolean;
  filesVia?: 'host' | 'agent';
  composerGoalOnly?: boolean;
  archives?: boolean;
  repositoryPicker?: boolean;
  outputs?: boolean;
  prediction?: 'codexPrediction' | 'kimiPrediction' | 'claudePrediction';
  settleMs?: number;
  checkout?: 'single' | 'multiple';
  share?: { chat: string; execute: string };
};
const codex: Profile = {
  protocol: 'codex',
  binaryFiles: true,
  steerAttachments: true,
  prediction: 'codexPrediction',
  archives: true,
  projects: 'named',
  forkPoint: 'turn',
  goal: true,
  remoteFolders: true,
  checkout: 'multiple',
  share: { chat: 'read-only', execute: 'workspace-write' },
};
const kimi: Profile = {
  protocol: 'kimi',
  binaryFiles: true,
  steerAttachments: true,
  partialActivity: true,
  prediction: 'kimiPrediction',
  settleMs: 400,
  archives: true,
  projects: 'named',
  forkPoint: 'number',
  goal: true,
  remoteFolders: true,
  checkout: 'multiple',
  share: { chat: 'manual', execute: 'manual' },
};
const openCode: Profile = {
  protocol: 'opencode',
  archives: true,
  forkPoint: 'turn',
  checkout: 'single',
  share: { chat: 'read-only', execute: 'edit' },
};
const localCLI = {
  filesVia: 'host',
  composerGoalOnly: true,
  messageTurns: true,
  projects: 'multiple',
  checkout: 'multiple',
  share: { chat: 'plan', execute: 'default' },
} as const;
const profiles: Record<ProviderID, Profile> = {
  codex: { ...codex, filesVia: 'agent' },
  'codex-local': { ...codex, filesVia: 'host' },
  kimi: { ...kimi, filesVia: 'agent' },
  'kimi-local': { ...kimi, filesVia: 'host' },
  opencode: { ...openCode, sessionCatalog: true, filesVia: 'host' },
  'opencode-web': { ...openCode, filesVia: 'agent' },
  claude: {
    ...localCLI,
    protocol: 'claude',
    prediction: 'claudePrediction',
    archives: true,
    forkPoint: 'turn',
  },
  'qwen-local': { ...localCLI, protocol: 'qwen', sessionCatalog: true },
  'hermes-local': { filesVia: 'host', protocol: 'hermes', sessionCatalog: true, checkout: 'single' },
  'hermes-web': {
    filesVia: 'agent',
    projectOptional: true,
    protocol: 'hermes',
    sessionCatalog: true,
    archives: true,
  },
  cursor: {
    protocol: 'cursor',
    partialActivity: true,
    projects: 'multiple',
    repositoryPicker: true,
    archives: true,
    outputs: true,
  },
  openclaw: {
    projectOptional: true,
    protocol: 'openclaw',
    sessionCatalog: true,
    composerGoalOnly: true,
    forkPoint: 'turn',
    outputs: true,
  },
  deepseek: {
    steerAttachments: true,
    protocol: 'dsh',
    archives: true,
    forkPoint: 'turn',
    remoteFolders: true,
  },
  relay: { protocol: 'relay', remoteFolders: true },
};
type Target = { provider?: string; sourceProvider?: string; hostName?: string };
export function sourceAgent(target?: Target) {
  return target?.provider === 'relay'
    ? target.sourceProvider || target.hostName || 'relay'
    : target?.provider;
}
export const forwardingPeer = (remoteId: string) => remoteId.split(':', 1)[0];
export function agentProfile(target?: Target): Readonly<Profile> {
  const key = sourceAgent(target);
  return key && Object.hasOwn(profiles, key) ? profiles[key as ProviderID] : { protocol: 'unknown' };
}
export function artifactRoute(target: Target) {
  return target.provider === 'relay' ? 'agent' : agentProfile(target).filesVia;
}
export function projectOptions(
  target?: Target,
  live?: { multiProject?: boolean; namedWorkspaces?: boolean },
) {
  if (!target) return { multi: false, named: false, browse: false };
  const profile = agentProfile(target);
  const multi = live?.multiProject ?? !!profile.projects;
  return {
    multi,
    named: multi && (live?.namedWorkspaces ?? profile.projects === 'named'),
    browse: target.provider === 'relay' || !!profile.remoteFolders,
  };
}

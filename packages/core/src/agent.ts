import type { AgentQuota } from './quota';
import type { ArtifactFile } from './artifacts';
import type { Frame, Session, Turn } from './kimi';
export type Attachment = { id: string; name: string; mime: string; size: number; data?: string; text?: string };
export type Skill = { name: string; description: string; path?: string };
/** A model the host offers. `efforts` are the reasoning levels it advertises; `group` is its provider. */
export type ModelOption = { isDefault?: boolean; id: string; name: string; group?: string; efforts?: string[]; defaultEffort?: string; thinking?: 'toggle' | 'always' | 'none' };
export type AgentCapabilities = { canLead?: boolean; canAuthorize?: boolean; mode?: string; permissions?: { id: string; name: string; detail?: string }[]; images: boolean; audio?: boolean; binaryFiles?: boolean; files: boolean; skills: Skill[]; modes: { id: string; name: string }[]; models: ModelOption[]; goal: boolean; plan: boolean; swarm?: boolean; tower?: boolean; goalControl?: boolean; nativeQueue?: boolean; nativeWriter?: boolean; nativeActions?: string[]; review?: boolean; steer?: boolean; steerAttachments?: boolean; rollback?: boolean; workspaceFiles?: boolean; workspaceDiff?: boolean; note?: string; compact?: boolean; readOnly?: string };
export const noCapabilities = (): AgentCapabilities => ({ images: false, files: false, skills: [], modes: [], models: [], goal: false, plan: false });
export type SendOptions = { lead?: boolean; workspaceName?: string; workspaceId?: string; workspaceRoots?: string[]; replyTurnId?: string; mediaId?: string; attachments?: Attachment[]; skill?: Skill; mode?: string; permission?: string; model?: string; effort?: string; goal?: string; plan?: boolean; swarm?: boolean; tower?: boolean };
export type SessionAction = 'archive' | 'delete' | 'fork' | 'rename';
export type ReviewTarget = { type: 'uncommittedChanges' } | { type: 'baseBranch'; branch: string } | { type: 'commit'; sha: string; title?: string } | { type: 'custom'; instructions: string };
export type MCPServer = { name: string; type: 'http'; url: string; headers: { name: string; value: string }[] };
export type CreateOptions = { workspaceName?: string; workspaceId?: string; workspaceRoots?: string[]; permission?: string; model?: string; remoteTools?: boolean; sharedSession?:boolean; taskTool?: {name:string; description:string; inputSchema:object}; mcpServers?: MCPServer[] };
export type DeviceOptions = { selectProject?: boolean; goal?: boolean; namedWorkspaces?: boolean; multiProject?: boolean; permissions?: AgentCapabilities['permissions']; actions: SessionAction[]; models: ModelOption[]; defaults?: { model?: string; effort?: string; permission?: string }; workspace: boolean; dispatch: boolean; note?: string };
export const dispatchInstructions = 'You are the lead Agent. Only on an explicit user @Agent or named agent mention, use the agent-connect MCP agent_connect tool. Discover targets, request one task per job using its exact device and project, and wait for the result or report background status. Never forward secrets or unrelated messages.';
export interface ChatAgent {
  remember?(row: Session): void;
  rememberProjects?(id: string, roots: string[]): void;
  /** Only attachment types the protocol supports before any session or model lookup. */
  readonly attachmentCapabilities?: Readonly<Pick<AgentCapabilities, 'images' | 'files' | 'binaryFiles'>>;
  createSession(device: string, cwd: string, options?: CreateOptions): Promise<Session>;
  workspacePermissions?(device: string, cwd: string): Promise<NonNullable<AgentCapabilities['permissions']>>;
  deviceOptions?(device: string, refresh?: boolean): Promise<DeviceOptions>;
  /** Provider-native inclusive cutoff for branching a running conversation without mutating it. */
  lastCompletedTurn?(device: string, session: string): Promise<string>;
  sessionAction?(device: string, session: string, action: SessionAction, value?: string): Promise<Session | void>;
  setRead?(device: string, session: string, read: boolean): Promise<boolean>;
  namedWorkspaces?(device: string): Promise<import('./project-folders').NamedWorkspace[]>;
  projectFolders?(device: string, path?: string): Promise<import('./project-folders').ProjectFolders>;
  createWorkspace?(device: string, path: string): Promise<void>;
  mcpStatus?(device: string, session: string): Promise<{ name: string; status: string; tools: number }[]>;
  configureDispatch?(session: string, servers: MCPServer[]): void;
  send(device: string, session: string, text: string, messageId: string, options?: SendOptions): Promise<unknown>;
  abort(device: string, session: string): Promise<unknown>;
  answer(device: string, session: string, interaction: string, body: any, expected?: string): Promise<unknown>;
  older(device: string, session: string, agent: string, ordinal: number): Promise<{ turns: Turn[]; has_more: boolean }>;
  /** Only a provider's own title or its dedicated naming endpoint. */
  initialTitle?(device: string, session: string): Promise<string | null>;
  setSuggestions?(device: string, id: string, enabled: boolean, reader?: symbol): void;
  predictPrompt?(device: string, session: string, turn: Turn, signal: AbortSignal): Promise<string | null>;
  followExternal?(device: string, session: string): () => void;
  watch(device: string, session: string | undefined, frame: (f: Frame) => void, status: (s: string) => void, progressive?:boolean): () => void;
  quota?(device: string): Promise<AgentQuota>;
  readFile?(device: string, session: string, path: string, cwd: string): Promise<ArtifactFile>;
  /** Resolve additional controls only when a control or skill catalog opens. */
  canQueue?(device: string, session: string): boolean;
  watchFiles?(device:string, cwd:string,path:string, id:string, changed:()=>void, disconnected:()=>void,session?:string): Promise<()=>Promise<void>>;
  native?(device: string, session: string, cwd: string, action: import('./session-native').NativeRequest): Promise<any>;
  controls?(device: string, session: string, cwd: string): Promise<AgentCapabilities>;
  capabilities?(device: string, session: string, cwd: string): Promise<AgentCapabilities>;
  goal?(device: string, session: string, objective?: string): Promise<any>;
  // Optional Codex-style capabilities; each is advertised via AgentCapabilities.
  review?(device: string, session: string, target: ReviewTarget, detached?: boolean): Promise<{ reviewThreadId: string }>;
  steer?(device: string, session: string, text: string, messageId: string, options?: SendOptions): Promise<unknown>;
  rollback?(device: string, session: string, turns: number): Promise<unknown>;
  canRevert?(device: string, session: string): boolean;
  revert?(device: string, session: string, beforeTurnId: string, expectedTail: string): Promise<void>;
  workspaceDiff?(device: string, cwd: string, session?: string, forge?: boolean): Promise<{ sha: string; diff: string }>;
  compact?(device: string, session: string, instruction?: string): Promise<unknown>;
  suspend?(): void;
}
export function textAttachments(options?: SendOptions) {
  return (options?.attachments || []).filter(a => a.text != null).map(a => `\n\n<attachment name=${JSON.stringify(a.name)}>\n${a.text}\n</attachment>`).join('');
}

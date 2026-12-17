import type { SessionAction } from '@agento/core/agent';
import type { HubSession } from '@agento/core/hub';
export type RowAction = SessionAction | 'read';
export type SessionRowProps = { session: HubSession; hideIcon?: boolean; device: string; offline: boolean; actions: readonly SessionAction[]; open(s: HubSession): void; act(s: HubSession, action: RowAction): void; onAppear?: () => void };

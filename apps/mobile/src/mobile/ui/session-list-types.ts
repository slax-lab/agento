import type { HubSession } from '@agento/core/hub';
import type { SessionSection } from '../presentation';
export type Props = {
  sections: SessionSection[]; plain: boolean; refresh(): Promise<void>; renderSession(item: HubSession): React.ReactElement;
  empty: React.ReactElement; more(): void; refreshing: boolean;
};

import type { HubSession } from '@agento/core/hub';
import type { DisplaySection } from '../presentation';
export type Props = {
  sections: DisplaySection[]; toggleSection(id: string): void; refresh(): Promise<void>; renderSession(item: HubSession): React.ReactElement;
  empty: React.ReactElement; more(): void; refreshing: boolean;
};

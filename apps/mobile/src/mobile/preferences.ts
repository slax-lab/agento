import { useCallback, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import type { ListGrouping } from './presentation';

// How the conversation list is shown on this phone, kept per paired Mac.
type ViewPreferences = { grouping: ListGrouping; scope: string; running: boolean; unread: boolean };
const empty = (): ViewPreferences => ({ grouping: 'recent', scope: 'all', running: false, unread: false });
export function useListPreferences(hostId: string) {
  const [value, setValue] = useState(empty);
  useEffect(() => {
    let cancelled = false;
    void SecureStore.getItemAsync('phone-list-' + hostId).then(raw => {
      if (cancelled || !raw) return;
      try { const v = JSON.parse(raw); setValue({ grouping: ['recent', 'device', 'project', 'agent'].includes(v.grouping) ? v.grouping : 'recent', scope: typeof v.scope === 'string' ? v.scope : 'all', running: v.running === true, unread: v.unread === true }); } catch { /* cosmetic */ }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [hostId]);
  const set = useCallback((patch: Partial<ViewPreferences>) => setValue(prev => {
    const next = { ...prev, ...patch };
    void SecureStore.setItemAsync('phone-list-' + hostId, JSON.stringify(next)).catch(() => {});
    return next;
  }), [hostId]);
  return { ...value, set };
}

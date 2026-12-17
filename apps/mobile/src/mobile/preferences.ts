import { useCallback, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import type { FocusFilter, ListGrouping } from './presentation';

// How the conversation list is shown on this phone, kept per paired Mac.
type ViewPreferences = { grouping: ListGrouping; scope: string; focus?: Exclude<FocusFilter, 'unread'>; unread: boolean };
const empty = (): ViewPreferences => ({ grouping: 'recent', scope: 'all', unread: false });
export function useListPreferences(hostId: string) {
  const [value, setValue] = useState(empty);
  useEffect(() => {
    let cancelled = false;
    void SecureStore.getItemAsync('phone-list-' + hostId).then(raw => {
      if (cancelled || !raw) return;
      try {
        const v = JSON.parse(raw);
        setValue({
          focus: ['attention', 'failed', 'running'].includes(v.focus) ? v.focus : v.running === true ? 'running' : undefined,
          unread: v.unread === true,
          grouping: ['recent', 'device', 'project', 'agent'].includes(v.grouping) ? v.grouping : 'recent',
          scope: typeof v.scope === 'string' ? v.scope : 'all',
        });
      } catch { /* cosmetic */ }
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

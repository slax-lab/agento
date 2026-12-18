import { File, Paths } from 'expo-file-system';
import { toggleGroup } from './presentation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

// The list may contain hundreds of projects. Keep the display state out of
// the size-limited keychain, scoped to the paired Mac. No session data.
export function useCollapsedGroups(hostId: string, search: string) {
  const file = useMemo(() => new File(Paths.document, 'groups-' + encodeURIComponent(hostId) + '.json'), [hostId]);
  const [saved, save] = useState(() => {
    try {
      const ids: unknown = file.exists ? JSON.parse(file.textSync()) : [];
      if (Array.isArray(ids)) return new Set<string>(ids.filter(id => typeof id === 'string'));
    } catch { /* A malformed preference should not block the list. */ }
    return new Set<string>();
  });
  const [temporary, change] = useState(() => ({ query: search, ids: new Set<string>() }));
  if (temporary.query !== search) change({ query: search, ids: new Set<string>() });
  const writes = useRef(Promise.resolve());
  const first = useRef(saved);
  useEffect(() => {
    if (saved === first.current) return;
    writes.current = writes.current.then(() => file.write(JSON.stringify([...saved]))).catch(() => {});
  }, [file, saved]);
  const searching = !!search;
  const toggleSection = useCallback((id: string) => {
    if (searching) change(old => ({ ...old, ids: toggleGroup(old.ids, id) }));
    else save(old => toggleGroup(old, id));
  }, [searching]);
  return { collapsed: searching ? temporary.ids : saved, toggleSection };
}

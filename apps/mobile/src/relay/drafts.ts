import { useCallback, useSyncExternalStore } from 'react';

// Drafts live outside the relay context: typing re-renders only the screen
// that reads the current conversation's draft, not every relay consumer.
type Update = Record<string, string> | ((values: Record<string, string>) => Record<string, string>);
export class DraftStore {
  private values: Record<string, string> = {};
  private listeners = new Set<() => void>();
  get(key: string) { return this.values[key] || ''; }
  set = (update: Update) => {
    const next = typeof update === 'function' ? update(this.values) : update;
    if (next === this.values) return;
    this.values = next; for (const listener of this.listeners) listener();
  };
  clear() { this.set({}); }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
}
export function useDraft(store: DraftStore, key: string) {
  const value = useSyncExternalStore(store.subscribe, () => store.get(key), () => store.get(key));
  const set = useCallback((text: string) => store.set(values => values[key] === text ? values : { ...values, [key]: text }), [store, key]);
  return [value, set] as const;
}

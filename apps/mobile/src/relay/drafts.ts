import type { Attachment, SendOptions } from '@agento/core/agent';
import { useCallback, useSyncExternalStore } from 'react';

// Drafts live outside the relay context: typing re-renders only the screen
// that reads the current conversation's draft, not every relay consumer.
type Update = Record<string, string> | ((values: Record<string, string>) => Record<string, string>);
export class DraftStore {
  private files = new Map<string, Attachment[]>();
  attachments(key: string) { return this.files.get(key) || []; }
  keep(key: string, files: Attachment[]) {
    this.files.delete(key);
    if (files.length) this.files.set(key, files);
    while (this.files.size > 3) this.files.delete(this.files.keys().next().value!);
  }
  private settings = new Map<string, SendOptions>();
  options(key: string) { return this.settings.get(key) || {}; }
  configure(key: string, options: SendOptions) {
    if (Object.values(options).some(Boolean)) this.settings.set(key, options);
    else this.settings.delete(key);
  }
  private values: Record<string, string> = {};
  private listeners = new Set<() => void>();
  get(key: string) { return this.values[key] || ''; }
  set = (update: Update) => {
    const next = typeof update === 'function' ? update(this.values) : update;
    if (next === this.values) return;
    this.values = next; for (const listener of this.listeners) listener();
  };
  clear() { this.files.clear(); this.settings.clear(); this.set({}); }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
}
export function useDraft(store: DraftStore, key: string) {
  const value = useSyncExternalStore(store.subscribe, () => store.get(key), () => store.get(key));
  const set = useCallback((text: string) => store.set(values => values[key] === text ? values : { ...values, [key]: text }), [store, key]);
  return [value, set] as const;
}

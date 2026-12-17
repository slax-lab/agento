import { forgetDeviceActions } from './options';
import { getRandomValues } from 'expo-crypto';
import { encodeSecret } from '@agento/transport/sealed';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';
import * as Device from 'expo-device';
import { RelayMobile, initialMobileState, type MobileState } from '@agento/transport/mobile';
import { errorMessage, type MobileCredentials, type RelaySocket } from '@agento/transport/protocol';
import * as Network from 'expo-network';
import { phoneCache, erase } from './cache';
import { forgetRelay, loadRelay, pairRelay, savedHosts, activateHost, type Host } from './storage';
import { DraftStore } from './drafts';

// A stable store that screens subscribe to by slice, so typing in one chat or a
// streaming reply only re-renders the components that read that data.
class Store {
  state: MobileState = initialMobileState();
  private listeners = new Set<() => void>();
  set(value: MobileState) { this.state = value; for (const l of this.listeners) l(); }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
}
type Relay = {
  hosts: Host[]; switchHost(id: string): Promise<void>;
  ready: boolean; credentials: MobileCredentials | null; error: string; setError(value: string): void;
  store: Store; drafts: DraftStore; pending: Map<string, { signature: string; id: string }>;
  pair(link: string): Promise<void>; request(method: string, values?: any): Promise<any>; select(key: string): Promise<void>; reconnect(): void; forget(): Promise<void>;
};
const RelayContext = createContext<Relay | null>(null);
const deviceName = () => Device.deviceName || (Platform.OS === 'ios' ? (Device.osName === 'iPadOS' ? '我的 iPad' : '我的 iPhone') : '我的 Android');

export function RelayProvider({ children }: PropsWithChildren) {
  const [ready, setReady] = useState(false), [credentials, setCredentials] = useState<MobileCredentials | null>(null), [error, setError] = useState('');
  const [store] = useState(() => new Store()), [drafts] = useState(() => new DraftStore()), [pending] = useState(() => new Map<string, { signature: string; id: string }>());
  const [hosts, setHosts] = useState<Host[]>([]);
  const cache = useRef<ReturnType<typeof phoneCache> | null>(null);
  const [session, setSession] = useState<RelayMobile | null>(null);
  const client = useRef<RelayMobile | null>(null), generation = useRef(0);
  const open = useCallback(function open(saved: MobileCredentials | null) {
    cache.current?.close(); cache.current = null;
    client.current?.stop(); client.current = null; setSession(null); store.set(initialMobileState()); setCredentials(saved); setError(''); pending.clear(); forgetDeviceActions();
    void savedHosts().then(setHosts, () => {});
    if (!saved) return;
    const disk = cache.current = phoneCache(saved);
    const next = new RelayMobile(saved, url => new WebSocket(url) as unknown as RelaySocket, value => { if (client.current === next) { store.set(value); disk.update(value); } }, () => {
      if (client.current !== next) return;
      disk.close(); void erase(saved).catch(() => {}); next.stop(); client.current = null; setSession(null); store.set(initialMobileState()); setCredentials(null); drafts.clear(); pending.clear(); forgetDeviceActions();
      setError('配对已失效或已被 Mac 撤销，请重新扫码。');
      void forgetRelay(saved).then(other => { if (!client.current && other) open(other); }).catch(e => setError(errorMessage(e)));
    }, () => encodeSecret(getRandomValues(new Uint8Array(32))));
    client.current = next; setSession(next);
    void disk.load().then(data => {
      if (data && client.current === next) next.hydrate(data.snapshot, data.chats, data.sidebar);
    }).catch(() => {});
    if (AppState.currentState === 'active') next.start();
  }, [store, drafts, pending]);
  useEffect(() => {
    const counter = generation, current = ++counter.current;
    void loadRelay().then(saved => { if (current === counter.current) open(saved); }, e => setError(errorMessage(e))).finally(() => { if (current === counter.current) setReady(true); });
    let lost = false;
    const network = Network.addNetworkStateListener(state => {
      if (state.isConnected === false || state.isInternetReachable === false) lost = true;
      else if (lost && state.isConnected && AppState.currentState === 'active') {
        lost = false; client.current?.reconnect();
      }
    });
    const subscription = AppState.addEventListener('change', value => { if (value === 'active') client.current?.start(); else if (value === 'background') { void cache.current?.flush(); client.current?.pause(); } });
    return () => { network.remove(); cache.current?.close(); subscription.remove(); counter.current++; client.current?.stop(); client.current = null; };
  }, [open]);
  const switchHost = useCallback(async (id: string) => {
    const saved = await activateHost(id);
    generation.current++; drafts.clear(); open(saved);
  }, [drafts, open]);
  const pair = useCallback(async (link: string) => { const saved = await pairRelay(link, deviceName()); generation.current++; drafts.clear(); open(saved); }, [open, drafts]);
  const request = useCallback(async (method: string, values: any = {}) => {
      if (!credentials || !session || session !== client.current) throw Error('配对已变化');
      const result = await session.request(method, values);
      if (session !== client.current) throw Error('配对已变化');
      return result;
  }, [credentials, session]);
  const select = useCallback((key: string) => session && session === client.current ? session.select(key) : Promise.reject(new Error('请先连接 Mac')), [session]);
  const reconnect = useCallback(() => { setError(''); client.current?.reconnect(); }, []);
  const forget = useCallback(async () => {
    if (!credentials) return;
    // Stop remote notifications before dropping the local pairing.
    if (store.state.online && store.state.workspace.features.includes('push')) await request('notifications', { token: '' });
    cache.current?.close();
    const other = await forgetRelay(credentials);
    generation.current++; drafts.clear(); open(other);
    await erase(credentials);
  }, [open, drafts, credentials, request, store]);
  const value = useMemo(() => ({ hosts, switchHost, ready, credentials, error, setError, store, drafts, pending, pair, request, select, reconnect, forget }), [hosts, switchHost, ready, credentials, error, store, drafts, pending, pair, request, select, reconnect, forget]);
  return <RelayContext value={value}>{children}</RelayContext>;
}
export function useRelay() {
  const context = useContext(RelayContext);
  if (!context) throw new Error('RelayProvider is required');
  return context;
}
// Subscribe to one slice of the relay state; components re-render only when it changes.
// The result is cached per store state, so a selector that derives a new array or
// object cannot make useSyncExternalStore loop; it re-runs only when the state changes.
export function useRelayState<T>(select: (state: MobileState) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const { store } = useRelay(), cache = useRef<{ state: MobileState; select: (state: MobileState) => T; value: T } | null>(null);
  const read = () => {
    const c = cache.current;
    if (c && c.state === store.state && c.select === select) return c.value;
    const value = select(store.state);
    cache.current = { state: store.state, select, value: c && equal(c.value, value) ? c.value : value };
    return cache.current.value;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}
export const useOnline = () => useRelayState(s => s.connected && s.online);

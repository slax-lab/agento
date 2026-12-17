import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import type { MobileCredentials } from '@agento/transport/protocol';
import type { MobileState } from '@agento/transport/mobile';
import type { Conversation } from '@agento/core/kimi';
import { previewTurns } from '@agento/transport/preview';
import * as SecureStore from 'expo-secure-store';

const cacheKey = (c: MobileCredentials) => 'preview-' + c.deviceId;
const file = (c: MobileCredentials) => new File(Paths.cache, cacheKey(c) + '.bin');
export async function erase(c: MobileCredentials) {
  await SecureStore.deleteItemAsync(cacheKey(c));
  await SecureStore.deleteItemAsync('notify-' + c.deviceId);
  const f = file(c);
  if (f.exists) await f.delete();
}

// A separate per-pairing key protects bounded read-only previews, never protocol state.
export function phoneCache(c: MobileCredentials) {
  let stopped = false, dirty = false, writing = false;
  let timer: ReturnType<typeof setTimeout> | undefined, latest: MobileState | undefined;
  const chats = new Map<string, Conversation>();
  const key = (async () => {
    const saved = await SecureStore.getItemAsync(cacheKey(c));
    if (saved) return AESEncryptionKey.import(saved, 'base64');
    const fresh = await AESEncryptionKey.generate();
    if (!stopped) await SecureStore.setItemAsync(cacheKey(c), await fresh.encoded('base64'), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    return fresh;
  })();
  async function load() {
    const secret = await key, f = file(c);
    if (!f.exists || f.size > 4000000 || stopped) return;
    const raw = await aesDecryptAsync(AESSealedData.fromCombined(await f.bytes()), secret);
    const data = JSON.parse(new TextDecoder().decode(raw));
    if (stopped || data.host !== c.hostId || Date.now() - data.time > 7 * 86400000) return;
    for (const [id, value] of data.chats) chats.set(id, value);
    return data;
  }
  async function flush() {
    clearTimeout(timer); timer = undefined;
    if (stopped || !dirty || writing || !latest) return;
    writing = true; dirty = false;
    try {
      const { snapshot, key: id, conversation, sidebar } = latest;
      const sessions = snapshot.sessions.slice(0, 500).map(s => ({ ...s, cached: true, preview: s.preview.slice(0, 256), title: s.title.slice(0, 256) }));
      const visible = new Set(sessions.map(s => s.id));
      for (const k of chats.keys()) if (!visible.has(k)) chats.delete(k);
      if (visible.has(id)) {
        const preview = previewTurns(conversation.turns, conversation);
        chats.delete(id);
        if (preview) chats.set(id, preview);
      }
      while (chats.size > 6) chats.delete(chats.keys().next().value!);
      const data = { host: c.hostId, time: Date.now(), sidebar, chats: [...chats],
        snapshot: { ...snapshot, refreshing: false, accounts: [], sessions, devices: snapshot.devices.map(d => ({ ...d, status: 'offline', loading: false, error: undefined })) } };
      const raw = new TextEncoder().encode(JSON.stringify(data));
      if (raw.length > 3900000) return;
      const bytes = await (await aesEncryptAsync(raw, await key)).combined();
      if (!stopped) await file(c).write(bytes);
    } catch { /* a cache miss falls back to the live connection */ }
    finally { writing = false; if (dirty && !stopped && !timer) timer = setTimeout(flush, 1500); }
  }
  return { load, flush, close() { stopped = true; clearTimeout(timer); },
    update(s: MobileState) {
      if (stopped || !s.listReady || !s.online || !s.connected) return;
      latest = s; dirty = true;
      if (!timer) timer = setTimeout(flush, 1800);
    },
  };
}

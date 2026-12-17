import { validSecret } from '@agento/transport/sealed';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { parsePairingLink, relayServer, type MobileCredentials } from '@agento/transport/protocol';

const key = 'agent-connect.relay';
const hosts = 'agent-connect.hosts';
export type Host = Pick<MobileCredentials, 'hostId' | 'hostName'>;
export async function savedHosts(): Promise<Host[]> {
  const raw = await SecureStore.getItemAsync(hosts);
  return raw ? JSON.parse(raw) : [];
}
const secure = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export async function remember(c: MobileCredentials) {
  const list = await savedHosts();
  await SecureStore.setItemAsync(key + '.' + c.hostId, JSON.stringify(c), secure);
  await SecureStore.setItemAsync(hosts, JSON.stringify([{ hostId: c.hostId, hostName: c.hostName }, ...list.filter(h => h.hostId !== c.hostId)]), secure);
  await SecureStore.setItemAsync(key, JSON.stringify(c), secure);
}
export async function activateHost(id: string) {
  const raw = await SecureStore.getItemAsync(key + '.' + id);
  if (!raw) throw Error('配对已失效');
  const c: MobileCredentials = JSON.parse(raw);
  if (c.hostId !== id || c.server !== relayServer() || !validSecret(c.secret)) throw Error('请重新配对');
  await remember(c);
  return c;
}
export async function loadRelay(): Promise<MobileCredentials | null> {
  if (Platform.OS === 'web') return null;
  const value = await SecureStore.getItemAsync(key); if (!value) return null;
  const saved: MobileCredentials = JSON.parse(value);
  // A pairing made against any other server cannot authenticate with the official relay.
  if (saved.server !== relayServer()) { await SecureStore.deleteItemAsync(key); return null; }
  if (!validSecret(saved.secret)) throw Error('中转已升级为端到端加密，请更新 Mac 插件并重新扫码配对。');
  if (!(await savedHosts()).some(h => h.hostId === saved.hostId)) await remember(saved);
  return saved;
}
export async function forgetRelay(c: MobileCredentials) {
  await SecureStore.deleteItemAsync(key + '.' + c.hostId);
  const remaining = (await savedHosts()).filter(h => h.hostId !== c.hostId);
  await SecureStore.setItemAsync(hosts, JSON.stringify(remaining), secure);
  await SecureStore.deleteItemAsync(key);
  return remaining.length ? activateHost(remaining[0].hostId) : null;
}
export async function pairRelay(link: string, deviceName: string): Promise<MobileCredentials> {
  if (Platform.OS === 'web') throw new Error('请使用 Agent Connect 手机 App 扫码');
  const { ticket, secret } = parsePairingLink(link), server = relayServer();
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(server + '/v1/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket, name: deviceName.slice(0, 120) }), signal: controller.signal });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(value.error || '配对失败，请重新生成二维码');
    if (![value.hostId, value.deviceId, value.token].every(v => typeof v === 'string' && /^[\w-]{43}$/.test(v))) throw new Error('服务器返回的配对信息无效');
    const credentials: MobileCredentials = { server, secret, hostId: value.hostId, deviceId: value.deviceId, token: value.token, hostName: String(value.hostName || '我的 Mac') };
    await remember(credentials);
    return credentials;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('连接中转服务器超时，请检查网络后重试');
    throw error;
  } finally { clearTimeout(timer); }
}

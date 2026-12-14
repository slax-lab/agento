import { validSecret } from '@agento/transport/sealed';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { parsePairingLink, relayServer, type MobileCredentials } from '@agento/transport/protocol';

const key = 'agent-connect.relay';
export async function loadRelay(): Promise<MobileCredentials | null> {
  if (Platform.OS === 'web') return null;
  const value = await SecureStore.getItemAsync(key); if (!value) return null;
  const saved: MobileCredentials = JSON.parse(value);
  // A pairing made against any other server cannot authenticate with the official relay.
  if (saved.server !== relayServer()) { await SecureStore.deleteItemAsync(key); return null; }
  if (!validSecret(saved.secret)) throw Error('中转已升级为端到端加密，请更新 Mac 插件并重新扫码配对。');
  return saved;
}
export async function forgetRelay() { if (Platform.OS !== 'web') await SecureStore.deleteItemAsync(key); }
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
    await SecureStore.setItemAsync(key, JSON.stringify(credentials), { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
    return credentials;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('连接中转服务器超时，请检查网络后重试');
    throw error;
  } finally { clearTimeout(timer); }
}

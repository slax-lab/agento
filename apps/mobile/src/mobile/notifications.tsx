import { useEffect, useState, useMemo } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import * as Device from 'expo-device';
import { errorMessage } from '@agento/transport/protocol';
import { useRelay, useRelayState } from '../relay/context';
import { Action, Group } from './ui/form';

const native = Constants.executionEnvironment !== 'storeClient' && Platform.OS !== 'web';
async function pushToken(ask: boolean) {
  const notifications = await import('expo-notifications');
  if (Platform.OS === 'android') await notifications.setNotificationChannelAsync('default', { name: '任务提醒', importance: notifications.AndroidImportance.HIGH });
  const result = ask ? await notifications.requestPermissionsAsync() : await notifications.getPermissionsAsync();
  if (!result.granted) throw Error('请在系统设置中允许通知');
  return (await notifications.getExpoPushTokenAsync({ projectId: Constants.expoConfig?.extra?.eas?.projectId })).data;
}
export function ReminderOptions() {
  const { credentials, request } = useRelay();
  const supported = useRelayState(s => s.online && s.workspace.features.includes('push'));
  const key = 'notify-' + credentials?.deviceId;
  const [enabled, set] = useState(false), [busy, wait] = useState(false);
  useEffect(() => { void SecureStore.getItemAsync(key).then(v => set(v === 'yes'), () => {}); }, [key]);
  const toggle = async () => {
    wait(true);
    try {
      const token = enabled ? '' : await pushToken(true);
      await request('notifications', { token });
      await SecureStore.setItemAsync(key, enabled ? 'no' : 'yes');
      set(!enabled);
    } catch (e) { Alert.alert('通知设置失败', errorMessage(e)); }
    finally { wait(false); }
  };
  if (!supported || !native || !Device.isDevice) return null;
  return <Group title="任务提醒" footer="仅向 Expo 推送服务发送设备通知凭证和通用状态，不含会话内容。开启后 iPhone 也会显示实时活动。">
    <Action disabled={busy} title={busy ? '正在设置…' : enabled ? '关闭完成和待处理提醒' : '开启完成和待处理提醒'} onPress={() => void toggle().then(() => update?.())} />
  </Group>;
}
let update: (() => void) | undefined;
export function LiveStatus() {
  const { credentials, request } = useRelay();
  const connected = useRelayState(s => s.online && s.workspace.features.includes('push'));
  const sessions = useRelayState(s => s.snapshot.sessions);
  const counts = useMemo(() => {
    let running = 0, waiting = 0;
    for (const r of sessions) { if (r.needsAttention) waiting++; else if (r.isRunning) running++; }
    return running + '/' + waiting;
  }, [sessions]);
  const [approved, set] = useState('');
  const enabled = !!credentials && approved === credentials.deviceId;
  useEffect(() => {
    let active = true;
    if (!credentials || !native || !Device.isDevice) return;
    const read = () => void SecureStore.getItemAsync('notify-' + credentials.deviceId).then(v => {
      if (!active) return;
      set(v === 'yes' ? credentials.deviceId : '');
      if (v === 'yes' && connected) void pushToken(false).then(token => active && request('notifications', { token })).catch(() => {});
    }, () => {});
    update = read; read();
    return () => { active = false; update = undefined; };
  }, [credentials, request, connected]);
  useEffect(() => {
    if (!native || Platform.OS !== 'ios' || !Device.isDevice || AppState.currentState !== 'active') return;
    const [running, waiting] = counts.split('/').map(Number);
    const show = () => void import('./live').then(module => module.display(enabled && connected ? running : 0, enabled && connected ? waiting : 0)).catch(() => {});
    show();
    const timer = enabled && connected && (running || waiting) ? setInterval(() => { if (AppState.currentState === 'active') show(); }, 60000) : undefined;
    return () => clearInterval(timer);
  }, [counts, enabled, connected]);
  return null;
}

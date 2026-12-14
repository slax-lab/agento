import { Alert, Platform } from 'react-native';
import { router } from 'expo-router';
import type { DeviceOptions, SessionAction } from '@agento/core/agent';
import type { HubSession } from '@agento/core/hub';
import { success } from './ui/haptics';
import type { RowAction } from './ui/session-row-types';

// Actions are those the session's own Agent advertises; the Mac validates each one again.
const cache = new Map<string, Promise<DeviceOptions>>();
export function deviceActions(request: (method: string, params: any) => Promise<any>, deviceId: string, refresh = false) {
  if (refresh || !cache.has(deviceId)) { const value = request('deviceOptions', { deviceId }) as Promise<DeviceOptions>; cache.set(deviceId, value); value.catch(() => cache.delete(deviceId)); }
  return cache.get(deviceId)!;
}
export function forgetDeviceActions() { cache.clear(); }
export function runSessionAction(request: (method: string, params: any) => Promise<any>, s: HubSession, action: RowAction, report: (title: string, e: unknown) => void, after?: (action: RowAction, result: any) => void) {
  const go = async (value?: string) => {
    try {
      const result = action === 'read' ? await request('readState', { key: s.id, read: !!s.unread, readVersion: s.readVersion ?? 0 }) : await request('sessionAction', { key: s.id, action, value });
      if (action === 'read' && result?.stale) throw Error('对话有新消息，请查看后再标记');
      if (action === 'fork' && (!result?.id || result.id === s.id)) throw Error('Agent 没有返回独立的新对话');
      success();
      if (after) after(action, result);
      else if (action === 'fork') router.push({ pathname: '/chat/[key]', params: { key: result.id } });
    } catch (e) { report('操作未完成', e); }
  };
  if (s.isRunning && action !== 'read' && action !== 'rename') return Alert.alert('任务仍在进行', '请先停止当前任务，再管理此对话。');
  if (action === 'rename' && Platform.OS !== 'ios') return router.push({ pathname: '/info/[key]', params: { key: s.id, rename: '1' } });
  if (action === 'rename') return Alert.prompt('重命名对话', undefined, [{ text: '取消', style: 'cancel' }, { text: '保存', onPress: (value?: string) => { if (value?.trim()) void go(value.trim()); } }], 'plain-text', s.title);
  if (action === 'delete') return Alert.alert('删除这个对话？', '会通过 Mac 删除 Agent 中的原始对话，无法撤销。', [{ text: '取消', style: 'cancel' }, { text: '删除', style: 'destructive', onPress: () => void go() }]);
  if (action === 'archive') return Alert.alert('归档这个对话？', '归档后不再出现在列表中，可在原 Agent 中恢复。', [{ text: '取消', style: 'cancel' }, { text: '归档', onPress: () => void go() }]);
  void go();
}
export type { SessionAction };

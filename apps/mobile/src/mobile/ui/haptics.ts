import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';
const supported = Platform.OS === 'ios' || Platform.OS === 'android';
export const tap = () => { if (supported) void Haptics.selectionAsync().catch(() => {}); };
export const success = () => { if (supported) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); };
export const warning = () => { if (supported) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}); };

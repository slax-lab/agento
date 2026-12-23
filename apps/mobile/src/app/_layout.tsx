import { LiveStatus } from "../mobile/notifications";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';
import { RelayProvider } from '../relay/context';
import { color } from '../mobile/theme';

// A render error in any screen shows a retry view instead of closing the app.
export { ErrorBoundary } from 'expo-router';

// Native UINavigationController stack: system bars, large titles, sheets and gestures.
export default function Layout() {
  const theme = useColorScheme() === 'dark' ? DarkTheme : DefaultTheme;
  return <RelayProvider><LiveStatus /><ThemeProvider value={theme}><Stack screenOptions={{ headerBackButtonDisplayMode: 'minimal', contentStyle: { backgroundColor: color.background } }}>
    <Stack.Screen name="index" options={{ title: '对话', headerLargeTitleEnabled: true, headerTransparent: true }} />
    <Stack.Screen name="chat/[key]" options={{ title: '', headerTransparent: false, scrollEdgeEffects: { top: 'hidden', bottom: 'hidden' } }} />
    <Stack.Screen name="info/[key]" options={{ title: '对话信息', presentation: 'modal', contentStyle: { backgroundColor: color.grouped } }} />
    <Stack.Screen name="new" options={{ title: '新对话', presentation: 'modal', contentStyle: { backgroundColor: color.grouped } }} />
    <Stack.Screen name="settings" options={{ title: '设置', presentation: 'modal', contentStyle: { backgroundColor: color.grouped } }} />
    <Stack.Screen name="pair" options={{ title: '连接 Mac', presentation: 'modal' }} />
    <Stack.Screen name="connect" options={{ title: '正在连接', presentation: 'modal' }} />
    <Stack.Screen name="operations" options={{title:'工作台',contentStyle:{backgroundColor:color.grouped}}}/>
    <Stack.Screen name="tasks" options={{ title: '调度任务' }} />
    <Stack.Screen name="changes" options={{ title: '文件改动', presentation: 'modal' }} />
    <Stack.Screen name="artifact" options={{ title: '文件', presentation: 'modal' }} />
  </Stack></ThemeProvider></RelayProvider>;
}

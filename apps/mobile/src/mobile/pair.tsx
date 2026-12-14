import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useRelay } from '../relay/context';
import { errorMessage, parsePairingLink } from '@agento/transport/protocol';
import { color } from './theme';
import { NativeButton } from './ui/native-button';
import { success, warning } from './ui/haptics';

// Scan the Mac's QR code; pasting the link is the fallback when the camera is unavailable.
export default function Pair() {
  const { manual } = useLocalSearchParams<{ manual?: string }>(), { pair } = useRelay();
  const [permission, requestPermission] = useCameraPermissions(), [active, setActive] = useState(false);
  const [link, setLink] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false), handled = useRef(false);
  const camera = manual !== '1';
  useFocusEffect(useCallback(() => { handled.current = false; setActive(AppState.currentState === 'active'); const sub = AppState.addEventListener('change', v => setActive(v === 'active')); return () => { setActive(false); sub.remove(); }; }, []));
  const connect = useCallback(async (value: string) => {
    if (handled.current) return;
    try { parsePairingLink(value); } catch (e) { setError(errorMessage(e)); warning(); return; }
    handled.current = true; setActive(false); setBusy(true); setError('');
    try { await pair(value.trim()); success(); router.dismissAll(); }
    catch (e) { handled.current = false; setActive(true); setError(errorMessage(e)); warning(); }
    finally { setBusy(false); }
  }, [pair]);
  const paste = async () => { const value = await Clipboard.getStringAsync(); setLink(value); if (value.startsWith('agent-connect://')) void connect(value); };
  const denied = permission && !permission.granted && !permission.canAskAgain;
  return <View style={{ flex: 1, backgroundColor: camera ? '#000' : color.grouped }}>
    <Stack.Screen options={{ title: camera ? '扫描二维码' : '粘贴配对链接', headerTransparent: camera, headerTintColor: camera ? '#FFFFFF' : undefined }} />
    <Stack.Toolbar placement="left"><Stack.Toolbar.Button onPress={() => router.back()}>取消</Stack.Toolbar.Button></Stack.Toolbar>
    {camera ? <>
      {permission?.granted && active && Platform.OS !== 'web' ? <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={busy ? undefined : r => void connect(r.data)} />
        : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
          <Text style={{ color: '#FFFFFF', fontSize: 17, textAlign: 'center' }}>{denied ? '相机权限已关闭。请在系统设置中允许，或改用粘贴链接。' : '需要相机来扫描 Mac 上的配对二维码。'}</Text>
          <View style={{ flexDirection: 'row', width: 240 }}><NativeButton title={denied ? '打开系统设置' : '允许使用相机'} prominent onPress={() => void (denied ? Linking.openSettings() : requestPermission())} /></View>
        </View>}
      <View pointerEvents="none" style={{ position: 'absolute', top: '28%', alignSelf: 'center', width: 240, height: 240, borderRadius: 28, borderWidth: 3, borderColor: '#FFFFFFCC' }} />
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 24, paddingBottom: 44, gap: 14, alignItems: 'center' }}>
        {busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: '#FFFFFFDD', fontSize: 15, textAlign: 'center' }}>{error || '对准 DSH「设置 → Agent 连接 → 手机 App」里的二维码'}</Text>}
        <View style={{ flexDirection: 'row', width: 240 }}><NativeButton title="粘贴配对链接" onPress={() => router.replace({ pathname: '/pair', params: { manual: '1' } })} /></View>
      </View>
    </> : <View style={{ padding: 20, gap: 16 }}>
      <Text style={{ fontSize: 15, lineHeight: 21, color: color.secondary }}>如果你已有 Agent Connect 配对链接，在这里粘贴即可。链接仅限本人使用，5 分钟内有效。</Text>
      <TextInput accessibilityLabel="配对链接" autoCapitalize="none" autoCorrect={false} multiline value={link} onChangeText={setLink} placeholder="agent-connect://connect?ticket=…" placeholderTextColor={color.tertiary}
        style={{ minHeight: 88, fontSize: 15, color: color.label, backgroundColor: color.surface, borderRadius: 12, padding: 12 }} />
      {!!error && <Text accessibilityRole="alert" style={{ fontSize: 14, color: color.red }}>{error}</Text>}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <NativeButton title="从剪贴板粘贴" onPress={() => void paste()} />
        <NativeButton title={busy ? '正在连接…' : '连接'} prominent disabled={busy || !link.trim()} onPress={() => void connect(link)} />
      </View>
    </View>}
  </View>;
}

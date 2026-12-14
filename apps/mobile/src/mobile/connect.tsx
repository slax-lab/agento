import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRelay } from '../relay/context';
import { errorMessage, pairingLink } from '@agento/transport/protocol';
import { Empty } from './ui/empty';
import { NativeButton } from './ui/native-button';
import { color } from './theme';

// Opened by the agent-connect://connect deep link from the system camera.
export default function Connect() {
  const { ticket = '', '#': secret = '' } = useLocalSearchParams<{ ticket?: string; '#'?: string }>(), { pair } = useRelay();
  const started = useRef<string | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (started.current === ticket) return; started.current = ticket;
    void pair(pairingLink(ticket, secret)).then(() => router.dismissAll(), e => setError(errorMessage(e)));
  }, [ticket, secret, pair]);
  return <View style={{ flex: 1, backgroundColor: color.grouped }}>
    <Stack.Screen options={{ title: '连接 Mac' }} />
    <Empty busy={!error} icon="warning" title={error ? '无法完成配对' : '正在连接你的 Mac'} detail={error || '正在验证配对信息，对话随后自动同步。'}>
      {!!error && <View style={{ flexDirection: 'row', width: 240, marginTop: 12 }}><NativeButton title="重新扫码" prominent onPress={() => router.replace('/pair')} /></View>}
    </Empty>
  </View>;
}

import { Image, ScrollView, Text, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { color } from './theme';
import { Icon } from './icon';
import { NativeButton } from './ui/native-button';
import type { IconName } from './icon-types';

const steps: { icon: IconName; title: string; detail: string }[] = [
  { icon: 'devices', title: '在 Mac 上打开 DSH', detail: '安装 Agent Connect 插件后，进入「设置 → Agent 连接 → 手机 App」。' },
  { icon: 'qr', title: '用本 App 扫描二维码', detail: '首次打开会自动生成二维码，5 分钟内有效。需要换码时点「重置二维码」。' },
  { icon: 'chat', title: '扫码后即可继续工作', detail: '对话、审批和任务都由 Mac 同步到手机。' },
];
export function Welcome() {
  return <>
    <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false, headerTransparent: true }} />
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 28, paddingTop: 40, paddingBottom: 28, gap: 36, maxWidth: 520, width: '100%', alignSelf: 'center' }}>
      <View style={{ alignItems: 'center', gap: 16 }}>
        <Image source={require('../../assets/icon.png')} style={{ width: 84, height: 84, borderRadius: 19 }} />
        <Text style={{ fontSize: 30, fontWeight: '700', color: color.label, textAlign: 'center' }}>Agent Connect</Text>
        <Text style={{ fontSize: 17, lineHeight: 24, color: color.secondary, textAlign: 'center' }}>在手机上继续 Mac 里的 Agent 对话。</Text>
      </View>
      <View style={{ gap: 22 }}>{steps.map(s => <View key={s.title} style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
        <View style={{ width: 36, alignItems: 'center', paddingTop: 2 }}><Icon name={s.icon} size={26} color={color.tint} /></View>
        <View style={{ flex: 1, gap: 3 }}><Text style={{ fontSize: 16, fontWeight: '600', color: color.label }}>{s.title}</Text><Text style={{ fontSize: 15, lineHeight: 21, color: color.secondary }}>{s.detail}</Text></View>
      </View>)}</View>
      <View style={{ flex: 1 }} />
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row' }}><NativeButton title="扫描配对二维码" prominent onPress={() => router.push('/pair')} /></View>
        <View style={{ flexDirection: 'row' }}><NativeButton title="粘贴配对链接" onPress={() => router.push({ pathname: '/pair', params: { manual: '1' } })} /></View>
        <Text style={{ fontSize: 12, lineHeight: 17, color: color.tertiary, textAlign: 'center' }}>手机只通过 agent-connect-api.lixapi.cn 中转连接你的 Mac，请只扫描自己的二维码。</Text>
      </View>
    </ScrollView>
  </>;
}

import { Image, Text, View } from 'react-native';
import { agentBrand, agentName } from '../presentation';
import { color } from '../theme';
import { Icon } from '../icon';

const brands: Record<string, number> = { codex: require('../assets/codex.png'), kimi: require('../assets/kimi.png'), claude: require('../assets/claude.png'), deepseek: require('../assets/deepseek.png') };
export function AgentIcon({ provider, size = 28 }: { provider: string; size?: number }) {
  const source = brands[agentBrand(provider)];
  if (source) return <Image source={source} style={{ width: size, height: size, borderRadius: size * 0.24 }} resizeMode="contain" accessibilityIgnoresInvertColors />;
  return <View style={{ width: size, height: size, borderRadius: size * 0.24, backgroundColor: color.fill, alignItems: 'center', justifyContent: 'center' }}>{provider ? <Text style={{ fontSize: size * 0.41, fontWeight: '600', color: color.label }}>{({ openclaw: 'OC', opencode: 'Op' } as Record<string, string>)[agentBrand(provider)] || agentName(provider).slice(0, 2)}</Text> : <Icon name="sparkles" size={size * 0.55} />}</View>;
}

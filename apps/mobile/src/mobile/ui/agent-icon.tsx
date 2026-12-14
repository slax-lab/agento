import { Image, View } from 'react-native';
import { agentBrand } from '../presentation';
import { color } from '../theme';
import { Icon } from '../icon';

const brands: Record<string, number> = { codex: require('../assets/codex.png'), kimi: require('../assets/kimi.png'), claude: require('../assets/claude.png'), qoder: require('../assets/qoder.png'), 'qoder-web': require('../assets/qoder.png'), deepseek: require('../assets/deepseek.png') };
export function AgentIcon({ provider, size = 28 }: { provider: string; size?: number }) {
  const source = brands[agentBrand(provider)];
  if (source) return <Image source={source} style={{ width: size, height: size, borderRadius: size * 0.24 }} resizeMode="contain" accessibilityIgnoresInvertColors />;
  return <View style={{ width: size, height: size, borderRadius: size * 0.24, backgroundColor: color.fill, alignItems: 'center', justifyContent: 'center' }}><Icon name="sparkles" size={size * 0.55} /></View>;
}

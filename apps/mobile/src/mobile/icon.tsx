import { SymbolView, type SymbolWeight } from 'expo-symbols';
import type { ColorValue } from 'react-native';
import { icons, type IconName } from './icon-types';
import { color as palette } from './theme';

export function Icon({ name, size = 20, color, weight }: { name: IconName; size?: number; color?: ColorValue; weight?: SymbolWeight }) {
  const [ios, android] = icons[name];
  return <SymbolView name={{ ios, android }} size={size} tintColor={color ?? palette.secondary} weight={weight} type="monochrome" resizeMode="scaleAspectFit" />;
}

import { Platform, PlatformColor, type ColorValue } from 'react-native';

// System semantic colours: they follow light/dark mode, increased contrast and
// the user's accent settings the same way first-party apps do.
const ios = (name: string) => PlatformColor(name) as ColorValue;
const android = (name: string) => PlatformColor(`@android:color/${name}`) as ColorValue;
const pick = (iosName: string, androidName: string, web: string): ColorValue => Platform.OS === 'ios' ? ios(iosName) : Platform.OS === 'android' ? android(androidName) : web;
export const color = {
  background: pick('systemBackground', 'background_light', '#FFFFFF'),
  grouped: pick('systemGroupedBackground', 'background_light', '#F2F2F7'),
  surface: pick('secondarySystemGroupedBackground', 'background_light', '#FFFFFF'),
  fill: pick('tertiarySystemFill', 'system_neutral2_100', '#EEEEF0'),
  label: pick('label', 'primary_text_light', '#000000'),
  secondary: pick('secondaryLabel', 'secondary_text_light', '#3C3C4399'),
  tertiary: pick('tertiaryLabel', 'tertiary_text_light', '#3C3C434D'),
  separator: pick('separator', 'system_neutral2_200', '#3C3C434A'),
  tint: pick('systemBlue', 'system_accent1_600', '#007AFF'),
  green: pick('systemGreen', 'holo_green_dark', '#34C759'),
  orange: pick('systemOrange', 'holo_orange_dark', '#FF9500'),
  red: pick('systemRed', 'holo_red_dark', '#FF3B30'),
  bubble: pick('secondarySystemFill', 'system_neutral2_100', '#E9E9EB'),
  code: pick('secondarySystemBackground', 'system_neutral2_50', '#F2F2F7'),
};
export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

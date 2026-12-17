import { TextInput } from 'react-native';
import { color } from '../theme';
export function TitleField({ value, change, focus, placeholder = "对话标题" }: { placeholder?: string; value: string; change(value: string): void; focus: boolean }) {
  return <TextInput style={{ padding: 14, fontSize: 16, color: color.label }} placeholder={placeholder} value={value} onChangeText={change} autoFocus={focus} maxLength={200} />;
}

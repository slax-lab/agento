import { TextField, useNativeState } from '@expo/ui/swift-ui';
export function TitleField({ value, change, focus, placeholder = "对话标题" }: { placeholder?: string; value: string; change(value: string): void; focus: boolean }) {
  const title = useNativeState(value);
  return <TextField text={title} onTextChange={change} autoFocus={focus} placeholder={placeholder} />;
}

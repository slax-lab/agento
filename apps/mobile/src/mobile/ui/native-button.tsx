import { Button, Host } from '@expo/ui';
import type { NativeButtonProps } from './native-button-types';

export function NativeButton({ title, onPress, prominent, disabled, fill = true }: NativeButtonProps) {
  return <Host matchContents={{ vertical: true }} style={fill ? { flex: 1 } : undefined}><Button label={title} variant={prominent ? 'filled' : 'outlined'} disabled={disabled} onPress={onPress} /></Host>;
}

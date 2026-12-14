import { Button, Host, Text } from '@expo/ui/swift-ui';
import { buttonStyle, controlSize, disabled as off, frame } from '@expo/ui/swift-ui/modifiers';
import type { NativeButtonProps } from './native-button-types';

// A SwiftUI button in its own host: system shape, Liquid Glass on iOS 26 and press feedback.
// The label carries the full-width frame so the glass shape spans the button.
export function NativeButton({ title, onPress, prominent, disabled, role, fill = true }: NativeButtonProps) {
  return <Host matchContents={{ vertical: true }} style={fill ? { flex: 1 } : undefined}>
    <Button role={role} onPress={onPress} modifiers={[buttonStyle(prominent ? 'glassProminent' : 'glass'), controlSize('large'), off(!!disabled)]}>
      <Text modifiers={fill ? [frame({ maxWidth: 10000 })] : undefined}>{title}</Text>
    </Button>
  </Host>;
}

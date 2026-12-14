import type { PropsWithChildren, ReactNode } from 'react';
import { Button, Form, Host, HStack, Image, LabeledContent, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { buttonStyle, disabled as off, font, foregroundStyle, lineLimit, tint } from '@expo/ui/swift-ui/modifiers';
import type { SFSymbol } from 'sf-symbols-typescript';

// Settings-style screens are a SwiftUI Form inside one host.
export function Sheet({ children }: PropsWithChildren) { return <Host style={{ flex: 1 }}><Form>{children}</Form></Host>; }
export function Group({ title, footer, children }: PropsWithChildren<{ title?: string; footer?: string }>) {
  return <Section title={title} footer={footer ? <Text>{footer}</Text> : undefined}>{children}</Section>;
}
const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });
export function Row({ title, value, detail, icon, onPress, destructive, chevron }: { title: string; value?: string; detail?: string; icon?: SFSymbol; onPress?: () => void; destructive?: boolean; chevron?: boolean }) {
  const body = <HStack spacing={12}>
    {icon && <Image systemName={icon} size={17} color={destructive ? 'red' : 'blue'} />}
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={destructive ? [foregroundStyle('red')] : onPress ? [foregroundStyle({ type: 'color', color: 'primary' })] : undefined}>{title}</Text>
      {!!detail && <Text modifiers={[font({ size: 13 }), secondary, lineLimit(3)]}>{detail}</Text>}
    </VStack>
    <Spacer />
    {!!value && <Text modifiers={[secondary, lineLimit(1)]}>{value}</Text>}
    {chevron && <Image systemName="chevron.right" size={13} color="secondary" />}
  </HStack>;
  return onPress ? <Button onPress={onPress} modifiers={[buttonStyle('plain')]}>{body}</Button> : body;
}
export function Value({ label, children }: { label: string; children: string }) { return <LabeledContent label={label}><Text modifiers={[secondary]}>{children}</Text></LabeledContent>; }
export function Action({ title, icon, onPress, destructive, disabled }: { title: string; icon?: SFSymbol; onPress(): void; destructive?: boolean; disabled?: boolean }) {
  return <Button label={title} systemImage={icon} role={destructive ? 'destructive' : undefined} onPress={onPress} modifiers={disabled ? [tint('gray'), off(true)] : destructive ? [tint('red')] : undefined} />;
}
export type { ReactNode };

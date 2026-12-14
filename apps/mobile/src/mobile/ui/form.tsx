import type { PropsWithChildren, ReactNode } from 'react';
import { FieldGroup, Host, ListItem, Text } from '@expo/ui';

// Android / web: Material settings list via the universal FieldGroup.
export function Sheet({ children }: PropsWithChildren) { return <Host style={{ flex: 1 }}><FieldGroup>{children}</FieldGroup></Host>; }
export function Group({ title, footer, children }: PropsWithChildren<{ title?: string; footer?: string }>) {
  return <FieldGroup.Section title={title}>{children}{footer ? <FieldGroup.SectionFooter><Text>{footer}</Text></FieldGroup.SectionFooter> : null}</FieldGroup.Section>;
}
export function Row({ title, value, detail, onPress }: { title: string; value?: string; detail?: string; icon?: string; onPress?: () => void; destructive?: boolean; chevron?: boolean }) {
  return <ListItem onPress={onPress} supportingText={detail}>{title}{value ? <ListItem.Trailing><Text>{value}</Text></ListItem.Trailing> : null}</ListItem>;
}
export function Value({ label, children }: { label: string; children: string }) { return <ListItem supportingText={children}>{label}</ListItem>; }
export function Action({ title, onPress }: { title: string; icon?: string; onPress(): void; destructive?: boolean; disabled?: boolean }) { return <ListItem onPress={onPress}>{title}</ListItem>; }
export type { ReactNode };

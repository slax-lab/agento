import { useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../icon';
import { color } from '../theme';

export type Choice = { id: string; label: string; detail?: string; group?: string };
type Props = { title: string; rows: Choice[]; selected?: string | string[]; onSelect(id: string): void; close(): void };

export function ChoiceSheet({ title, rows, selected, onSelect, close }: Props) {
  const [search, setSearch] = useState('');
  const insets = useSafeAreaInsets();
  const checked = (id: string) => Array.isArray(selected) ? selected.includes(id) : selected === id;
  const query = search.trim().toLowerCase();
  const terms = query.split(/\s+/);
  const data = query ? rows.filter(r => {
    const text = [r.label, r.detail, r.group, r.id].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  }) : rows;
  return <Modal transparent animationType="fade" onRequestClose={close}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0005' }}>
      <Pressable onPress={close} accessibilityLabel="取消" style={{ position: 'absolute', inset: 0 }} />
      <View style={{ maxHeight: '85%', width: '100%', maxWidth: 580, alignSelf: 'center', paddingBottom: Math.max(insets.bottom, 16), borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: color.background }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', padding: 18 }}>
          <Text style={{ flex: 1, fontWeight: '600', fontSize: 18, color: color.label }}>{title}</Text>
          <Pressable accessibilityLabel="关闭" hitSlop={12} onPress={close}><Icon name="close" size={18} /></Pressable>
        </View>
        {rows.length > 7 && <TextInput accessibilityLabel={'搜索' + title} placeholder={'搜索' + title} placeholderTextColor={color.secondary} autoCapitalize="none" autoCorrect={false} value={search} onChangeText={setSearch}
          style={{ backgroundColor: color.fill, color: color.label, fontSize: 16, borderRadius: 12, padding: 12, marginHorizontal: 16, marginBottom: 8 }} />}
        <FlatList data={data} keyboardShouldPersistTaps="handled" keyExtractor={r => r.id}
          ListEmptyComponent={<Text style={{ padding: 20, color: color.secondary }}>没有匹配项</Text>}
          renderItem={({ item, index }) => <>
            {!!item.group && data[index - 1]?.group !== item.group && <Text style={{ color: color.secondary, paddingHorizontal: 20, paddingVertical: 8, fontSize: 13 }}>{item.group}</Text>}
            <Pressable accessibilityRole={Array.isArray(selected) ? 'checkbox' : 'radio'} accessibilityState={{ checked: checked(item.id) }} onPress={() => { close(); onSelect(item.id); }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? color.fill : undefined, gap: 10 })}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ color: checked(item.id) ? color.tint : color.label, fontSize: 16 }}>{item.label}</Text>
                {!!item.detail && <Text style={{ color: color.secondary, fontSize: 13 }}>{item.detail}</Text>}
              </View>
              {checked(item.id) && <Icon name="check" color={color.tint} size={17} />}
            </Pressable>
          </>} />
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

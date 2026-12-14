import { Alert, Pressable, ScrollView, Text } from 'react-native';
import { Icon } from '../icon';
import { color } from '../theme';
import { composerModel, effortName, type ComposerMenuProps } from './composer-menu-types';

// Android / web: a row of chips that open system dialogs.
export function ComposerMenu({ caps, options, change, current, disabled, attach, goal }: ComposerMenuProps) {
  const models = caps?.models || [];
  const { title: modelTitle, efforts, effort } = composerModel(models, current, options);
  const permissions = caps?.permissions || [], permission = permissions.find(p => p.id === (options.permission || current.permission));
  const choose = (title: string, rows: { label: string; run(): void }[]) => Alert.alert(title, undefined, [...rows.slice(0, 8).map(r => ({ text: r.label, onPress: r.run })), { text: '取消', style: 'cancel' as const }]);
  const chip = (label: string, onPress: () => void) => <Pressable key={label} disabled={disabled} onPress={onPress} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, backgroundColor: color.fill, opacity: disabled ? 0.4 : 1 }}><Text style={{ fontSize: 13, color: color.label }}>{label}</Text></Pressable>;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
    {(caps?.images || caps?.files) && <Pressable disabled={disabled} onPress={() => choose('添加附件', [...(caps?.images ? [{ label: '照片图库', run: () => attach('photos') }, { label: '拍照', run: () => attach('camera') }] : []), { label: '选择文件', run: () => attach('files') }])}><Icon name="plus" size={20} /></Pressable>}
    {!models.length && !!modelTitle && <Text numberOfLines={1} style={{ color: color.secondary }}>{modelTitle}</Text>}
    {!!models.length && chip(modelTitle || '默认模型', () => choose('模型', models.map(m => ({ label: m.name, run: () => change({ model: m.id === current.model ? undefined : m.id, effort: undefined }) }))))}
    {efforts.length > 1 && chip(effortName(effort || ''), () => choose('思考强度', efforts.map(e => ({ label: effortName(e), run: () => change({ effort: e }) }))))}
    {!!permissions.length && chip(permission?.name || '权限', () => choose('权限', permissions.map(p => ({ label: p.name, run: () => change({ permission: p.id }) }))))}
    {caps?.plan && chip(options.plan ? '计划 ✓' : '计划', () => change({ plan: !options.plan }))}
    {caps?.goal && chip(options.goal ? 'Goal ✓' : 'Goal', goal)}
  </ScrollView>;
}

import { useState } from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { Icon } from '../icon';
import { color } from '../theme';
import { modelRows } from '../workflow';
import { ChoiceSheet, type Choice } from './choice';
import { composerModel, effortName, type ComposerMenuProps } from './composer-menu-types';

export function ComposerMenu({ caps, options, change, current, disabled, attach, goal, goalMode, context }: ComposerMenuProps) {
  const models = caps?.models || [];
  const modes = caps?.modes.filter(m => !caps.plan || m.id !== 'plan') || [];
  const { title, efforts, effort, model } = composerModel(models, current, options);
  const permissions = caps?.permissions || [], permission = options.permission || current.permission;
  const [menu, setMenu] = useState<{title: string; rows: Choice[]; selected?: string; onSelect(id: string): void}>();
  const chip = (label: string, onPress: () => void) => <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 16, backgroundColor: color.fill, opacity: disabled ? 0.4 : 1 }}><Text style={{ fontSize: 13, color: color.label }}>{label}</Text></Pressable>;
  return <>
    <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
      {(caps?.images || caps?.files) && <Pressable accessibilityLabel="添加附件" style={{ padding: 6 }} disabled={disabled} onPress={() => setMenu({ title: '添加附件', rows: [...(caps.images ? [{ id: 'photos', label: '照片图库' }, { id: 'camera', label: '拍照' }] : []), { id: 'files', label: caps.files ? '选择文件' : '选择图片文件' }], onSelect: id => attach(id === 'files' || id === 'camera' ? id : 'photos') })}><Icon name="plus" size={20} /></Pressable>}
      {!models.length && !!title && <Text numberOfLines={1} style={{ color: color.secondary }}>{title}</Text>}
      {!!models.length && chip(title || '默认模型', () => setMenu({ title: '模型', rows: modelRows(models), selected: model?.id, onSelect: id => change({ model: id === current.model ? undefined : id, effort: undefined }) }))}
      {efforts.length > 1 && chip(effortName(effort || '思考强度'), () => setMenu({ title: '思考强度', rows: efforts.map(e => ({ id: e, label: effortName(e) })), selected: effort, onSelect: v => change({ effort: v }) }))}
      {!!permissions.length && chip(permissions.find(p => p.id === permission)?.name || '权限', () => setMenu({ title: '权限', rows: permissions.map(p => ({ id: p.id, label: p.name, detail: p.detail })), selected: permission, onSelect: id => change({ permission: id === current.permission ? undefined : id }) }))}
      {!!modes.length && chip('工作模式', () => setMenu({ title: '工作模式', rows: modes.map(m => ({ id: m.id, label: m.name })), selected: options.mode, onSelect: mode => change({ mode, plan: undefined }) }))}
      {!!caps?.skills.length && chip('技能', () => setMenu({ title: '技能', rows: caps.skills.map((s,i) => ({ id: String(i), label: s.name, detail: s.description })), onSelect: id => change({ skill: caps.skills[Number(id)] }) }))}
      {caps?.plan && chip(options.plan ? '计划 ✓' : '计划', () => change({ plan: !options.plan, mode: undefined }))}
      {caps?.goal && chip(goalMode ? '目标 ✓' : '目标', goal)}
      {!!context?.total && <Text style={{ color: color.secondary, fontSize: 13 }}>上下文 {Math.round(context.used / context.total * 100)}%</Text>}
    </ScrollView>
    {menu && !disabled && <ChoiceSheet {...menu} close={() => setMenu(undefined)} />}
  </>;
}

import { Button, Host, HStack, Image, Menu, Section, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, controlSize, disabled as off, font, layoutPriority, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { composerModel, effortName, type ComposerMenuProps } from './composer-menu-types';

// Native SwiftUI menus for the per-message options the Agent advertises.
export function ComposerMenu({ caps, options, change, current, disabled, attach, goal, goalMode, context }: ComposerMenuProps) {
  const models = caps?.models || [];
  const modes = caps?.modes.filter(m => !caps.plan || m.id !== 'plan') || [];
  const { title: modelTitle, efforts, effort, model } = composerModel(models, current, options);
  const permissions = caps?.permissions || [], permission = permissions.find(p => p.id === (options.permission || current.permission));
  const attachments = !!(caps?.images || caps?.files);
  const groups = [...new Set(models.map(m => m.group || ''))];
  const check = (on: boolean) => on ? 'checkmark' as const : undefined;
  const settings = !!(modelTitle || models.length || permissions.length || context?.total);
  const title = modelTitle || (models.length ? '默认模型' : '选项');
  const strength = effort ? effortName(effort) : '';
  const more = !!(caps?.skills.length || modes.length || caps?.plan || caps?.goal || attachments);
  if (!more && !settings) return null;
  // Let the parent propose the actual space left beside Send. Asking SwiftUI
  // for its intrinsic width would allow long model labels to cover the button.
  return <Host alignment="leading" style={{ flex: 1 }}>
    <HStack spacing={6} modifiers={[off(disabled)]}>
      {more && <Menu label={<Image systemName="plus" size={17} />} modifiers={[buttonStyle('glass'), controlSize('regular'), accessibilityLabel('添加附件和工具')]}>
        {attachments && <Section title="附件">
          {caps?.images && <Button systemImage="photo.on.rectangle" label="照片图库" onPress={() => attach('photos')} />}
          {caps?.images && <Button systemImage="camera" label="拍照" onPress={() => attach('camera')} />}
          <Button systemImage="doc" label={caps?.files ? '选择文件' : '选择图片文件'} onPress={() => attach('files')} />
        </Section>}
        {(caps?.plan || caps?.goal) && <Section title="任务">
          {caps?.plan && <Button systemImage={options.plan ? 'checkmark' : 'list.bullet.clipboard'} label={options.plan ? '关闭计划模式' : '先制定计划'} onPress={() => change({ plan: !options.plan, mode: undefined })} />}
          {caps?.goal && <Button systemImage="scope" label={goalMode ? '退出目标模式' : '设置持续目标'} onPress={goal} />}
        </Section>}
        {!!modes.length && <Menu label="工作模式" systemImage="dial.medium">
          <Button systemImage={check(!options.mode)} label="默认" onPress={() => change({ mode: undefined })} />
          {modes.map(m => <Button key={m.id} systemImage={check(options.mode === m.id)} label={m.name} onPress={() => change({ mode: m.id, plan: undefined })} />)}
        </Menu>}
        {!!caps?.skills.length && <Menu label="Skill" systemImage="sparkles">
          <Button systemImage={check(!options.skill)} label="不使用" onPress={() => change({ skill: undefined })} />
          {caps.skills.map(s => <Button key={s.name + (s.path || '')} systemImage={check(options.skill?.name === s.name)} label={s.name} onPress={() => change({ skill: s })} />)}
        </Menu>}
      </Menu>}
      {settings && <Menu label={<HStack spacing={5}>
        <Text modifiers={[font({ size: 14, weight: 'medium' }), lineLimit(1)]}>{title}</Text>
        {!!strength && <Text modifiers={[font({ size: 13 }), layoutPriority(1), lineLimit(1)]}>{'· ' + strength}</Text>}
        <Image systemName="chevron.down" size={10} />
      </HStack>} modifiers={[buttonStyle('plain'), accessibilityLabel(['模型与选项', title, strength].filter(Boolean).join('，'))]}>
        {!models.length && !!modelTitle && <Section title="当前模型"><Text>{modelTitle}</Text></Section>}
        {groups.map(g => <Section key={g} title={g || '模型'}>
          {models.filter(m => (m.group || '') === g).map(m => <Button key={m.id} systemImage={check(m.id === model?.id)} label={m.name} onPress={() => change({ model: m.id === current.model ? undefined : m.id, effort: undefined })} />)}
        </Section>)}
        {efforts.length > 1 && <Section title="思考强度">{efforts.map(e => <Button key={e} systemImage={check(e === effort)} label={effortName(e)} onPress={() => change({ effort: e === current.effort && !options.model ? undefined : e })} />)}</Section>}
        {!!permissions.length && <Section title="权限">{permissions.map(p => <Button key={p.id} systemImage={check(p.id === permission?.id)} label={p.detail ? `${p.name} · ${p.detail}` : p.name} onPress={() => change({ permission: p.id === current.permission ? undefined : p.id })} />)}</Section>}
        {!!context && context.total > 0 && <Section title="上下文"><Text>{`已使用 ${Math.round(context.used / context.total * 100)}%`}</Text></Section>}
      </Menu>}
    </HStack>
  </Host>;
}

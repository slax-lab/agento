export const codexFullAccess = 'full-access';

const presets = [
  { id: 'read-only', name: '只读', detail: '仅查看文件，不允许写入或联网', profile: ':read-only',
    approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } },
  { id: 'workspace-write', name: '工作区可写', detail: '可修改项目文件，越权操作需确认', profile: ':workspace',
    approvalPolicy: 'on-request', sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } },
  { id: codexFullAccess, name: '完全访问', detail: '可读写任意文件、执行命令和联网，无需逐次确认', profile: ':danger-full-access',
    approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } },
];

export function codexPermissions(profiles?: { id: string; allowed: boolean }[]) {
  return presets.filter(p => !profiles || profiles.some(v => v.id === p.profile && v.allowed === true))
    .map(({ id, name, detail }) => ({ id, name, detail }));
}

export function codexPermission(approval: unknown, sandbox: unknown) {
  const type = (sandbox as { type?: string })?.type;
  const preset = presets.find(p => p.sandboxPolicy.type === type && p.approvalPolicy === approval);
  return preset?.id ?? (typeof approval === 'string' ? approval : undefined);
}

// Thread RPCs take a sandbox mode, while turn/start takes a policy object.
// Always replace both dimensions, including when leaving full access.
export function codexAccess(id: string | undefined, target: 'thread' | 'turn') {
  if (!id) return {};
  const preset = presets.find(p => p.id === id);
  if (preset) return { approvalPolicy: preset.approvalPolicy, ...(target === 'thread'
    ? { sandbox: preset.sandbox } : { sandboxPolicy: preset.sandboxPolicy }) };
  // Older clients may still submit a standalone approval policy.
  if (target === 'turn' && ['untrusted', 'on-request', 'never'].includes(id)) return { approvalPolicy: id };
  throw Error('Codex 不支持所选权限');
}

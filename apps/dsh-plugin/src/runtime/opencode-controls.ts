import { textAttachments, type SendOptions } from '@agento/core/agent';

type Read = (path: string) => Promise<unknown>;
const names = { plan: '计划', build: '构建' };
async function catalog(read: Read, path: string): Promise<any[]> {
  const rows = await read(path).catch(() => null);
  return Array.isArray(rows) ? rows.filter((r) => typeof r?.name === 'string' && !!r.name.trim()) : [];
}
export async function openCodeSkills(read: Read) {
  const commands = await catalog(read, '/command');
  // /skill may contain items shadowed by a project command. Only offer
  // effective skill commands, without transferring the underlying template.
  const counts = new Map<string, number>();
  for (const { name } of commands) counts.set(name, (counts.get(name) || 0) + 1);
  return commands
    .filter((c) => c.source === 'skill' && counts.get(c.name) === 1)
    .map((c) => ({
      name: String(c.name),
      description: typeof c.description === 'string' ? c.description : '',
    }));
}
export async function openCodeControls(read: Read) {
  const [agents, skills] = await Promise.all([catalog(read, '/agent'), openCodeSkills(read)]);
  const modes = agents
    .filter((a) => !a.hidden && !a.disable && ['primary', 'all'].includes(a.mode))
    .map(({ name: id }) => ({
      id: String(id),
      name: Object.hasOwn(names, id) ? names[id as keyof typeof names] : String(id),
    }));
  return { modes: modes.filter((a) => a.id !== 'plan'), skills, plan: modes.some((a) => a.id === 'plan') };
}

export function openCodeInput(text: string, options: SendOptions) {
  const [providerID, ...parts] = options.model?.split('/') || [];
  const model = providerID && parts.length ? { providerID, modelID: parts.join('/') } : undefined;
  const agent = options.plan ? 'plan' : options.mode;
  const files = (options.attachments || [])
    .filter((a) => a.mime.startsWith('image/') && a.data)
    .map((a) => ({
      type: 'file',
      mime: a.mime,
      filename: a.name,
      url: 'data:' + a.mime + ';base64,' + a.data,
    }));
  const shared = { ...(agent && { agent }), ...(options.effort && { variant: options.effort }) };
  const extra = textAttachments(options);
  const command = options.skill?.name;
  if (command) {
    const prefix = '/' + command;
    const input =
      text === prefix || (text.startsWith(prefix) && /\s/.test(text[prefix.length]))
        ? text.slice(prefix.length).trimStart()
        : text;
    return {
      path: '/command',
      body: {
        ...shared,
        command,
        arguments: input + extra,
        ...(model && { model: options.model }),
        ...(files.length && { parts: files }),
      },
    };
  }
  return {
    path: '/prompt_async',
    body: { ...shared, parts: [{ type: 'text', text: text + extra }, ...files], ...(model && { model }) },
  };
}

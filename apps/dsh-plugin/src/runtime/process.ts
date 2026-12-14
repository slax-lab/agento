import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import { platform, platformCall } from './platform';

export async function processTransport(
  agent: string,
  cwd?: string,
  args?: string[],
): Promise<ProcessTransport> {
  return platform().local.transport(agent, cwd, args) as ProcessTransport;
}
export async function processRPC(agent: string, cwd?: string, args?: string[]) {
  return new StdioRPC(await processTransport(agent, cwd, args));
}
export async function localAvailable(agent: string) {
  const list = await platformCall<any[]>('localCatalog');
  return list.some((a) => a.id === agent && a.installed && a.enabled);
}

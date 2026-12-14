// Explicit live protocol smoke for local Codex (app-server) and Claude Code (stream-json):
// creates isolated marker conversations; never approves tools.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { CodexClient } from '@agento/core/codex';
import { ClaudeClient } from '@agento/core/claude';
import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import { ConversationPool } from '@agento/core/conversation-pool';
import type { ChatAgent } from '@agento/core/agent';
const home = homedir(), cwd = process.cwd() + '/build/smoke-workspace'; await mkdir(cwd, { recursive: true });
const commands: Record<string, string[]> = {
  codex: ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', 'app-server'],
  claude: [home + '/.local/bin/claude', '--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
};
function transport(id: string, args: string[] = []): ProcessTransport {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: home + '/.local/devtools/node/current/bin:' + process.env.PATH, NO_COLOR: '1' }; delete env.CLAUDECODE;
  const [program, ...prefix] = commands[id], p = spawn(program, [...prefix, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = ''; const t: ProcessTransport = { write: v => new Promise((resolve, reject) => p.stdin.write(JSON.stringify(v) + '\n', e => e ? reject(e) : resolve())), close: () => { p.stdin.end(); p.kill(); } };
  p.stdout.setEncoding('utf8'); p.stdout.on('data', chunk => { buffer += chunk; let at: number; while ((at = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); try { t.onMessage?.(JSON.parse(line)); } catch {} } });
  p.stderr.resume(); p.on('error', e => t.onClose?.(e.message)); p.on('close', code => t.onClose?.('process exited: ' + code)); return t;
}
async function probe(id: string) {
  let client: ChatAgent & { sessions(d: string): Promise<any> };
  if (id === 'codex') client = new CodexClient({} as any, { available: async () => true, connect: async () => { const rpc = new StdioRPC(transport(id)); await rpc.rpc('initialize', { clientInfo: { name: 'agent-connect-smoke', version: '0.4.0' }, capabilities: { experimentalApi: true } }); rpc.notify('initialized'); return rpc; } });
  else client = new ClaudeClient({ available: async () => true, uuid: randomUUID, sessions: async () => [], history: async () => [], process: async (_cwd, args) => transport(id, args) });
  const pool = new ConversationPool(() => {});
  try {
    const list = await client.sessions('localhost'); console.log(JSON.stringify({ agent: id, listed: list.items.length }));
    const resumeID = process.argv.find(a => a.startsWith('--resume='))?.slice(9);
    const session = resumeID ? list.items.find((s: any) => s.id === resumeID) : await client.createSession('localhost', cwd);
    if (!session) throw new Error('Resume target is not in the local session list');
    const entry = pool.open(session.id, client, 'localhost', session.id, cwd); await pool.ready(entry, 60000);
    console.log(JSON.stringify({ agent: id, connected: true, capabilities: { ...entry.capabilities, skills: entry.capabilities.skills.length, models: entry.capabilities.models.length } }));
    const marker = 'AGENT_CONNECT_' + id.toUpperCase() + '_OK';
    await client.send('localhost', session.id, 'This is a connection test. Do not use tools, read files, or change anything. Reply exactly: ' + marker, randomUUID());
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      if (entry.conversation.interactions.length) throw new Error('Requires user approval');
      if (entry.conversation.error) throw new Error(entry.conversation.error);
      const text = entry.conversation.turns.flatMap(t => t.items).filter(i => i.type === 'assistant_message').map(i => i.text || '').join('');
      if (text.includes(marker) && !entry.conversation.turns.some(t => t.status === 'running')) { console.log(JSON.stringify({ agent: id, roundTrip: true, sessionId: session.id })); return; }
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('Reply timed out');
  } catch (e) { console.log(JSON.stringify({ agent: id, failure: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; }
  finally { pool.closeAll(); client.suspend?.(); }
}
await Promise.all((process.argv.slice(2).filter(a => !a.startsWith('--')).length ? process.argv.slice(2).filter(a => !a.startsWith('--')) : ['codex', 'claude']).map(probe));
setTimeout(() => process.exit(process.exitCode || 0), 1000);

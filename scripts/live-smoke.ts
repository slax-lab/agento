// Explicit read-only by default. --send-test creates one isolated smoke-test conversation.
// Credentials are only read from a caller-provided private file and never logged.
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { KimiClient, type Runtime, type Tokens } from '@agento/core/kimi';
const authPath = process.env.KIMI_AUTH_FILE;
if (!authPath) throw new Error('Set KIMI_AUTH_FILE to a private device-authorization file');
const raw = JSON.parse(await fs.readFile(authPath, 'utf8'));
let tokens: Tokens = raw.accessToken ? raw : { accessToken: raw.access_token, refreshToken: raw.refresh_token, expiresAt: 0, deviceId: raw._device_id };
const io: Runtime = {
  uuid: randomUUID, load: async () => tokens, save: async value => { if (value) { tokens = value; await fs.writeFile(authPath, JSON.stringify(value), { mode: 0o600 }); } },
  request: async (url, options) => { const res = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) }); return { status: res.status, text: await res.text() }; },
  socket: (url, token) => new WebSocket(url, { headers: { Authorization: 'Bearer ' + token } }) as any,
};
const client = new KimiClient(io); await client.restore();
const { devices } = await client.devices(); const device = devices.find(d => d.status === 'online');
if (!device) throw new Error('No online remote device');
const page = await client.sessions(device.device_id);
console.log(JSON.stringify({ devices: devices.length, loadedSessions: page.items.length, totalSessions: page.total }));
const shouldSend = process.argv.includes('--send-test');
const session = shouldSend ? await client.createSession(device.device_id, process.cwd()) : page.items.find(s => s.activity === 'idle');
if (!session) throw new Error('No idle session to verify');
await new Promise<void>((resolve, reject) => {
  let sent = false, sawReply = false;
  const timeout = setTimeout(() => { close(); reject(new Error('Timed out waiting for remote conversation')); }, 60000);
  const close = client.watch(device.device_id, session.id, frame => {
    if (frame.type === 'turns') {
      console.log(JSON.stringify({ websocket: 'snapshot', turns: frame.turns.length }));
      if (!shouldSend) { clearTimeout(timeout); close(); resolve(); }
      else if (!sent) { sent = true; void client.send(device.device_id, session.id, '这是 Agent Connect 连通性测试。请只回复 AGENT_CONNECT_OK，不调用工具、不读取或修改任何文件。', randomUUID()).catch(reject); }
    }
    if (frame.type === 'item.ended' && frame.item?.type === 'assistant_message') { sawReply ||= frame.item.text?.includes('AGENT_CONNECT_OK'); }
    if (shouldSend && frame.type === 'turn.ended') { console.log(JSON.stringify({ completed: frame.turn.outcome, expectedReplyReceived: sawReply })); clearTimeout(timeout); close(); if (sawReply) resolve(); else reject(new Error('Expected reply not received')); }
  }, status => { if (status === '已连接') console.log('Remote stream connected'); });
});

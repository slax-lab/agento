import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';

await mkdir('build', { recursive: true });
const path = 'build/relay-dev.private.json';
let settings;
try { settings = JSON.parse(await readFile(path, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; settings = { registrationKey: randomBytes(32).toString('base64url') }; await writeFile(path, JSON.stringify(settings, null, 2), { mode: 0o600 }); }
// Mac and phone clients only connect to https://agent-connect-api.lixapi.cn.
// This local relay serves Go development and the scripted smoke test (RELAY_SMOKE_SERVER).
console.log('本地中转服务：127.0.0.1:8787，仅用于 Go 开发与脚本测试；客户端固定连接 https://agent-connect-api.lixapi.cn。');
console.log(`接入密钥保存在 ${path}（仅本机可读）。`);
execFileSync('go', ['build', '-o', '../../build/agent-connect-relay', '.'], { cwd: 'apps/relay', stdio: 'inherit' });
const child = spawn('../../build/agent-connect-relay', [], { cwd: 'apps/relay', stdio: 'inherit', env: { ...process.env, RELAY_LISTEN: process.env.RELAY_LISTEN || '127.0.0.1:8787', RELAY_REGISTRATION_KEY: settings.registrationKey } });
process.on('SIGINT', () => child.kill('SIGINT')); process.on('SIGTERM', () => child.kill('SIGTERM')); child.on('exit', code => { process.exitCode = code || 0; });

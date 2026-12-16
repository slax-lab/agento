import { agentNames } from '@agento/core/mentions';
import { services } from './services.mjs';

// Each Agent has one entry. WorkBuddy exposes two destinations under one login brand.
export const remoteAgents = ['codex', 'kimi', 'deepseek', ...Object.keys(services).filter(k => k !== 'workbuddy-pc')];
export const remoteName = id => id === 'workbuddy' ? 'WorkBuddy' : agentNames[id];

export function agentConnections(data, endpoints) {
  const devices = new Map();
  const byAgent = kind => kind === 'workbuddy-pc' ? 'workbuddy' : kind;
  for (const d of data.devices || []) {
    if (!d.local) devices.set(d.id, d);
  }
  return remoteAgents.map(id => {
    const hosts = [...devices.values()].filter(d => byAgent(d.provider) === id);
    const entries = (endpoints || []).filter(s => byAgent(s.kind) === id)
      .map(s => ({ ...s, destination: services[s.kind].fixed ? services[s.kind].name : s.host, device: devices.get(JSON.stringify([s.kind, s.id])) }));
    const account = data.accounts?.find(a => a.id === id);
    const total = Math.max(entries.length, hosts.length);
    const connected = id === 'codex' ? data.codexAccounts?.length : account?.connected;
    const unverified = id === 'codex' && data.codexAccounts?.some(a => !a.authorized);
    const online = hosts.filter(d => d.access === 'ready' && d.status === 'online' && !d.reconnecting).length;
    const pending = hosts.filter(d => d.access === 'pairing-required').length;
    const errors = entries.some(s => s.error) || account?.error ||
      (id === 'codex' && data.codexAccounts?.some(a => a.error));
    const status = [
      online ? (total > 1 ? online + '/' + total + ' 在线' : '在线') : '',
      pending ? pending + ' 待配对' : '',
      errors ? '连接异常' : unverified && !pending ? '待验证' : '',
    ].filter(Boolean).join(' · ') || (hosts.some(d => d.reconnecting) ? '重连中' :
      hosts.some(d => d.status === 'offline') ? '离线' :
      total ? '待核验' : connected ? (id === 'codex' ? '待配对' : '已授权') : '');
    return { id, hosts, entries, account, status, tone: errors || pending || unverified ? 'wait' : online ? 'on' : '' };
  });
}

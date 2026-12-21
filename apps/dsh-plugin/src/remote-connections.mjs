import { agentNames } from '@agento/core/mentions';

import { cloudProviders } from '@agento/core/hub';
import { forwardingPeer } from '@agento/core/agent-profiles';

export function desktopPeer(key) {
  try {
    const [provider, remote] = JSON.parse(key);
    if (provider === 'relay' && typeof remote === 'string') return forwardingPeer(remote);
  } catch { /* Old snapshots can lack a routing key. */ }
}

export const remoteAgents = ['codex', 'kimi', 'deepseek', ...cloudProviders];
export const remoteName = id => agentNames[id];

export function agentConnections(data) {
  const devices = new Map();
  for (const d of data.devices || []) {
    if (!d.local) devices.set(d.id, d);
  }
  return remoteAgents.map(id => {
    const hosts = [...devices.values()].filter(d => d.provider === id);
    const account = data.accounts?.find(a => a.id === id);
    const total = hosts.length;
    const connected = id === 'codex' ? data.codexAccounts?.length : account?.connected;
    const unverified = id === 'codex' && data.codexAccounts?.some(a => !a.authorized);
    const online = hosts.filter(d => d.access === 'ready' && d.status === 'online' && !d.reconnecting).length;
    const pending = hosts.filter(d => d.access === 'pairing-required').length;
    const errors = account?.error ||
      (id === 'codex' && data.codexAccounts?.some(a => a.error));
    const status = [
      online ? (total > 1 ? online + '/' + total + ' 在线' : '在线') : '',
      pending ? pending + ' 待配对' : '',
      errors ? '连接异常' : unverified && !pending ? '待验证' : '',
    ].filter(Boolean).join(' · ') || (hosts.some(d => d.reconnecting) ? '重连中' :
      hosts.some(d => d.status === 'offline') ? '离线' :
      total ? '待核验' : connected ? (id === 'codex' ? '待配对' : '已授权') : '');
    return { id, hosts, account, status, tone: errors || pending || unverified ? 'wait' : online ? 'on' : '' };
  });
}

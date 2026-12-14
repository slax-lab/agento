import { decode64 } from './codex-stream';
export const tokenClaims = (token: string) => JSON.parse(decode64(token.split('.')[1]));
export const tokenIdentity = (token: string) => tokenClaims(token)['https://api.openai.com/auth'] || {};
export function codexAccountKey(token: string) {
  try {
    const identity = tokenIdentity(token);
    const account = identity.chatgpt_account_id || identity.account_id;
    const user = identity.chatgpt_account_user_id || identity.account_user_id || identity.user_id;
    if (typeof account === 'string' && account && typeof user === 'string' && user) return JSON.stringify([account, user]);
  } catch { /* A malformed token must never match another login. */ }
}
export function sameCodexAccount(previousToken: string, nextToken: string) {
  const key = codexAccountKey(previousToken);
  return !!key && key === codexAccountKey(nextToken);
}
export function enrollmentAccountMatches(accountUserId: string, identity: Record<string, unknown>) {
  const accountId = identity.chatgpt_account_id || identity.account_id;
  const accountUser = identity.chatgpt_account_user_id || identity.account_user_id;
  return typeof accountUserId === 'string' && !!accountUserId && (accountUserId === accountUser || (!!accountId && accountUserId === identity.user_id));
}
export function validateStepUp(token: string, loginToken: string, now = Date.now()) {
  const claims = tokenClaims(token), user = tokenIdentity(token), expected = tokenIdentity(loginToken);
  const accountUser = expected.chatgpt_account_user_id || expected.account_user_id;
  if (!accountUser || (user.chatgpt_account_user_id || user.account_user_id) !== accountUser || ((user.chatgpt_account_id || user.account_id) && (user.chatgpt_account_id || user.account_id) !== (expected.chatgpt_account_id || expected.account_id))) throw new Error('Codex 二次验证账号不匹配，请使用桌面端相同账号和工作空间');
  const scopes = [...new Set([...(typeof claims.scope === 'string' ? claims.scope.split(/\s+/) : []), ...(Array.isArray(claims.scp) ? claims.scp : [])].filter(Boolean))];
  if (scopes.length !== 1 || scopes[0] !== 'codex.remote_control.enroll') throw new Error('Codex 二次验证未授予设备注册权限');
  if (!Number.isFinite(claims.iat) || now / 1000 - claims.iat > 300 || claims.iat * 1000 > now + 60000 || !Number.isFinite(claims.pwd_auth_time) || now - claims.pwd_auth_time > 300000 || claims.pwd_auth_time > now + 60000 || (Number.isFinite(claims.exp) && claims.exp * 1000 <= now)) throw new Error('Codex 二次验证已过期，请重新验证');
}
// The remote-control challenge uses epoch seconds; token responses use ISO dates.
export function challengeExpiration(value: unknown) {
  const time = typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) throw new Error('Codex 注册挑战有效期格式不正确');
  return time;
}

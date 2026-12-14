import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { limited } from './net.mjs';

const base = 'https://qoder.com',
  originDate = 978307200,
  sessions = base + '/m/sessions';
const now = () => Date.now() / 1000 - originDate;
const ua =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';
const same = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path;
const valid = (c) =>
  ['.qoder.com', 'qoder.com'].includes(c.domain) &&
  c.name !== 'qoder_mobile_device_id' &&
  c.path?.startsWith('/') &&
  !!c.value &&
  c.expires > now();
export function checkedPath(path) {
  if (
    typeof path !== 'string' ||
    !/^\/api\/v[12]\//.test(path) ||
    path.includes('..') ||
    path.includes('://') ||
    /%2e|%5c|\\/i.test(path.split('?')[0])
  )
    throw Error('不支持的 Qoder 接口');
  return new URL(path, base);
}
export class Cookies {
  constructor(entries = []) {
    this.entries = entries.map((c) => ({ ...c, expires: c.expires || now() + 604800 })).filter(valid);
  }
  header(url, deviceId) {
    if (url.origin !== base) throw Error('无效 Qoder 地址');
    const items = this.entries
      .filter(
        (c) =>
          valid(c) &&
          (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/')),
      )
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => c.name + '=' + c.value);
    if (/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(deviceId))
      items.push('qoder_mobile_device_id=' + deviceId);
    return items.join('; ');
  }
  receive(url, headers, sent) {
    if (url.origin !== base) throw Error('无效 Qoder 地址');
    let changed = false;
    for (const line of headers) {
      const [pair, ...parts] = line.split(';'),
        i = pair.indexOf('=');
      if (i < 1) continue;
      const opts = new Map(
        parts.map((v) => {
          const [k, ...rest] = v.trim().split('=');
          return [k.toLowerCase(), rest.join('=')];
        }),
      );
      const expires = opts.has('max-age')
        ? now() + Number(opts.get('max-age'))
        : Date.parse(opts.get('expires')) / 1000 - originDate;
      const c = {
        name: pair.slice(0, i).trim(),
        value: pair.slice(i + 1),
        domain: (opts.get('domain') || url.hostname).toLowerCase(),
        path: opts.get('path') || url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/',
        secure: opts.has('secure'),
        httpOnly: opts.has('httponly'),
        expires: Number.isFinite(expires) ? expires : now() + 604800,
      };
      if (!['qoder.com', '.qoder.com'].includes(c.domain) || c.name === 'qoder_mobile_device_id') continue;
      const match = (x) => same(x, c);
      if (this.entries.find(match) !== sent.find(match)) continue;
      this.entries = this.entries.filter((x) => !match(x));
      if (valid(c)) this.entries.push(c);
      changed = true;
    }
    return changed;
  }
}
function denied(status, text) {
  if (status === 401) return true;
  try {
    return /^(unauthorized|unauthenticated)$/i.test(JSON.parse(text).errorCode);
  } catch {
    return false;
  }
}
export async function* eventLines(body) {
  const decoder = new TextDecoder();
  let carry = '';
  for await (const bytes of body) {
    carry += decoder.decode(bytes, { stream: true });
    if (carry.length > 16 * 1024 * 1024) throw Error('Qoder 事件过大');
    const end = carry.endsWith('\r') ? carry.length - 1 : carry.length;
    const part = carry.slice(0, end).replace(/\r\n?/g, '\n');
    const i = part.lastIndexOf('\n');
    if (i >= 0) {
      yield part.slice(0, i + 1);
      carry = part.slice(i + 1) + carry.slice(end);
    }
  }
  if (carry.endsWith('\r')) yield carry.slice(0, -1) + '\n';
}

export class Qoder {
  constructor(vault, system, signal, request = fetch) {
    this.vault = vault;
    this.system = system;
    this.signal = signal;
    this.fetch = request;
    this.epoch = 0;
    this.retryAt = 0;
    this.streams = new Set();
  }
  get record() {
    return this.vault.entry('qoder-web', 'web-session-v1');
  }
  get cookies() {
    return (this.jar ??= new Cookies(this.record.loadJSON()?.entries));
  }
  save() {
    this.record.saveJSON(this.jar.entries.length ? this.jar : null);
  }
  cancel() {
    this.screen?.abort();
  }
  close() {
    this.epoch++;
    this.cancel();
    for (const c of this.streams) c.abort();
  }
  logout() {
    this.close();
    this.jar = new Cookies();
    this.record.remove();
  }
  async authorize(show) {
    if (this.screen) throw Error('Qoder 正在登录');
    const screen = (this.screen = new AbortController()),
      id = randomUUID();
    const signal = AbortSignal.any([this.signal, screen.signal, AbortSignal.timeout(show ? 600000 : 12000)]);
    const before = this.cookies.entries.slice();
    let readAt = 0,
      checkedAt = 0;
    try {
      this.system({
        op: 'open',
        id,
        show,
        ua,
        cookies: show ? [] : before.map(({ domain, path, name, value }) => ({ domain, path, name, value })),
      });
      while (!signal.aborted) {
        const read = Date.now() > readAt;
        const step = this.system({ op: 'poll', id, read });
        if (step.closed) throw Error('已取消 Qoder 登录');
        if (read) {
          readAt = Date.now() + 750;
          const candidate = new Cookies(step.cookies);
          if (
            candidate.entries.length &&
            Date.now() > checkedAt &&
            (show || candidate.header(new URL(sessions)) !== this.cookies.header(new URL(sessions)))
          ) {
            checkedAt = Date.now() + 1800;
            const r = await this.send({ path: '/api/v1/me', method: 'GET' }, candidate, signal);
            const data = await limited(r, 2 * 1024 * 1024);
            signal.throwIfAborted();
            if (r.status === 200 && JSON.parse(data) && !JSON.parse(data).errorCode) {
              if (show || before.every((c) => this.cookies.entries.includes(c))) {
                this.jar = candidate;
                this.save();
              }
              return true;
            }
          }
        }
        await sleep(show ? 25 : 60, undefined, { signal });
      }
      return false;
    } finally {
      if (this.screen === screen) this.screen = null;
      try {
        this.system({ op: 'close', id });
      } catch {}
    }
  }
  renew() {
    if (this.renewing) return this.renewing;
    if (this.screen || this.retryAt > Date.now() || !this.cookies.entries.length) return false;
    this.retryAt = Date.now() + 60000;
    return (this.renewing = this.authorize(false)
      .catch(() => false)
      .finally(() => {
        this.renewing = null;
      }));
  }
  async send({ path, deviceId, method = 'GET', body }, jar, signal, sse = false) {
    const url = checkedPath(path),
      sent = jar.entries.slice(),
      epoch = this.epoch;
    const headers = {
      'User-Agent': ua,
      'X-Requested-With': 'XMLHttpRequest',
      Origin: base,
      Referer: sessions,
      Accept: sse ? 'text/event-stream' : 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'X-Qoder-Remote-Api-Version': sse || /^\/api\/v1\/(remote|qcloud)\//.test(path) ? '6' : '4',
    };
    if (deviceId) headers['X-Qoder-Mobile-Device-Id'] = deviceId;
    const cookie = jar.header(url, deviceId);
    if (cookie) headers.Cookie = cookie;
    const res = await this.fetch(url, {
      method,
      headers,
      signal,
      redirect: 'error',
      body: body == null ? undefined : JSON.stringify(body),
    });
    if (epoch !== this.epoch) throw Error('登录已取消');
    if (jar.receive(url, res.headers.getSetCookie(), sent) && jar === this.jar) this.save();
    return res;
  }
  async request(p, retry = true) {
    const epoch = this.epoch;
    const res = await this.send(p, this.cookies, AbortSignal.any([this.signal, AbortSignal.timeout(45000)]));
    const text = (await limited(res, 64 * 1024 * 1024)).toString();
    if (
      retry &&
      p.method === 'GET' &&
      p.deviceId &&
      denied(res.status, text) &&
      (await this.renew()) &&
      epoch === this.epoch
    )
      return this.request(p, false);
    return { status: res.status, text };
  }
  stream(path, deviceId, onEvent, onClose, onOpen) {
    const ctrl = new AbortController();
    this.streams.add(ctrl);
    const signal = AbortSignal.any([ctrl.signal, this.signal]);
    void (async () => {
      const res = await this.send({ path, deviceId }, this.cookies, signal, true);
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 401) await this.renew();
        throw Error('Qoder 连接失败 ' + res.status);
      }
      onOpen();
      for await (const chunk of eventLines(res.body)) {
        if (!signal.aborted) onEvent(chunk);
      }
    })()
      .then(
        () => {
          if (!signal.aborted) onClose('');
        },
        (e) => {
          if (!signal.aborted) onClose(e.message);
        },
      )
      .finally(() => this.streams.delete(ctrl));
    return { close: () => ctrl.abort() };
  }
}

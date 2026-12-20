import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray, toByteArray } from 'base64-js';
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import type { RelayMessage } from './protocol';

export const secureVersion = 'ac2';
// Negotiated inside the authenticated welcome/confirm. A message occupies a
// contiguous sequence of boxes on the ordered socket, scoped to one key epoch.
export const framing = 1;
const maxMessage = 32 * 1024 * 1024;
const peerLimit = 180 * 1024;
export const maxContent = 12 * 1024 * 1024;
export const validSecret = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
export const encodeSecret = (bytes: Uint8Array) => fromByteArray(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export type PhoneKey = { hostId: string; deviceId: string; secret: string };
const reject = (): never => { throw Error('加密连接校验失败，请重新连接或扫码配对'); };

// Each handshake mixes independent random challenges from both endpoints.
// Only a fresh QR fragment supplies the 256-bit pairing secret. Tickets and
// bearer tokens are visible to the relay and must never be used as key material.
export class SealedChannel {
  private readonly tx: Uint8Array;
  private readonly rx: Uint8Array;
  private sent = 0;
  private received = 0;
  private assembly?: { chunks: Uint8Array[]; total: number; offset: number; started: number };
  constructor(pair: PhoneKey, clientNonce: string, hostNonce: string, private host: boolean) {
    if (![pair.secret, clientNonce, hostNonce].every(validSecret)) reject();
    const salt = strToU8(JSON.stringify([secureVersion, pair.hostId, pair.deviceId, clientNonce, hostNonce]));
    const material = hkdf(sha256, toByteArray(pair.secret + '='), salt, strToU8('agent-connect/relay/session'), 64);
    this.tx = material.subarray(host ? 0 : 32, host ? 32 : 64);
    this.rx = material.subarray(host ? 32 : 0, host ? 64 : 32);
  }
  private nonce(index: number) {
    if (!Number.isSafeInteger(index)) reject();
    const bytes = new Uint8Array(24);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, Math.floor(index / 4294967296));
    view.setUint32(20, index >>> 0);
    return bytes;
  }
  seal(message: RelayMessage) {
    return this.encrypt(strToU8(JSON.stringify(message)));
  }
  *boxes(message: RelayMessage, multipart: boolean) {
    const bytes = strToU8(JSON.stringify(message));
    const limit = this.host ? 1024 * 1024 : peerLimit;
    if (bytes.length <= limit || (!multipart && this.host && bytes.length <= maxContent - 1024)) {
      yield this.encrypt(bytes);
      return;
    }
    if (!multipart) throw Error('消息过大，请更新接收端的 Agento 后重试');
    if (bytes.length > maxMessage) throw Error('中转消息超过 32 MB，请分批发送');
    const size = this.host ? 768 * 1024 : 128 * 1024;
    for (let offset = 0; offset < bytes.length; offset += size) {
      const data = fromByteArray(bytes.subarray(offset, offset + size));
      yield this.seal({ type: 'part', offset, total: bytes.length, data });
    }
  }
  receive(box: unknown, multipart: boolean): RelayMessage | undefined {
    const m = this.open(box);
    if (m.type !== 'part') return this.assembly ? reject() : m;
    const { offset, total, data } = m;
    const size = this.host ? 128 * 1024 : 768 * 1024;
    if (!multipart || !Number.isSafeInteger(total) || total <= 0 || total > maxMessage ||
        typeof data !== 'string' || data.length > 4 * Math.ceil(size / 3) ||
        offset !== (this.assembly?.offset ?? 0)) return reject();
    const chunk = toByteArray(data);
    if (!chunk.length || chunk.length !== Math.min(total - offset, size)) return reject();
    const buffer = this.assembly ??= { chunks: [] as Uint8Array[], total, offset: 0, started: Date.now() };
    if (total !== buffer.total || Date.now() - buffer.started > 60000) return reject();
    buffer.chunks.push(chunk);
    buffer.offset += chunk.length;
    if (buffer.offset < total) return;
    this.assembly = undefined;
    const bytes = new Uint8Array(total);
    for (const [i, part] of buffer.chunks.entries()) bytes.set(part, i * size);
    const message = JSON.parse(strFromU8(bytes));
    return message && typeof message.type === 'string' ? message : reject();
  }
  private encrypt(raw: Uint8Array) {
    if (raw.length > maxContent) throw Error('中转消息过大，请分批发送');
    // Independent dictionaries. Never mix authentication material into
    // compressed application data. Tiny patches skip the compression pass.
    const zipped = raw.length >= 1024 ? deflateSync(raw, { level: 1 }) : undefined;
    const compressed = !!zipped && zipped.length + 32 < raw.length;
    const payload = compressed ? zipped! : raw;
    const plain = new Uint8Array(payload.length + 5);
    plain[0] = Number(compressed);
    new DataView(plain.buffer).setUint32(1, raw.length);
    plain.set(payload, 5);
    return fromByteArray(xchacha20poly1305(this.tx, this.nonce(this.sent++)).encrypt(plain));
  }
  open(box: unknown): RelayMessage {
    if (typeof box !== 'string' || box.length > (maxContent + 24) * 4 / 3 || !box.length) return reject();
    // Consume a receive counter only after successful authentication. Strict
    // order is intentional: a gap invalidates the delta base, so reconnect.
    const plain = xchacha20poly1305(this.rx, this.nonce(this.received)).decrypt(toByteArray(box));
    if (plain.length < 6 || plain[0] > 1) return reject();
    const length = new DataView(plain.buffer, plain.byteOffset).getUint32(1);
    if (!length || length > maxContent) return reject();
    const body = plain.subarray(5);
    const bytes = plain[0] ? inflateSync(body, { out: new Uint8Array(length + 1) }) : body;
    if (bytes.length !== length) return reject();
    const m = JSON.parse(strFromU8(bytes));
    if (!m || typeof m.type !== 'string') return reject();
    this.received++;
    return m;
  }
}

// Existing relays already route opaque request.params and event.data to a
// single peer. The method, result, event, error and RPC ID are all inside.
export class PhoneChannel {
  private nonce?: string;
  multipart = false;
  private channel?: SealedChannel;
  constructor(private pair: PhoneKey, private random: () => string) {}
  get started() { return !!this.nonce; }
  reset() { this.multipart = false; this.nonce = undefined; this.channel = undefined; }
  hello() {
    this.reset();
    this.nonce = this.random();
    if (!validSecret(this.nonce)) reject();
    return { type: 'request', method: secureVersion, id: 'hello', params: { device: this.pair.deviceId, nonce: this.nonce } };
  }
  receive(frame: RelayMessage): RelayMessage | undefined {
    if (frame.type !== 'event' || frame.event !== secureVersion || !this.nonce) return reject();
    if (!this.channel) {
      const candidate = new SealedChannel(this.pair, this.nonce, frame.data?.nonce, false);
      const welcome = candidate.open(frame.data.box);
      if (welcome.type !== 'welcome') return reject();
      this.multipart = welcome.framing === framing;
      this.channel = candidate;
      return { type: 'welcome' };
    }
    const data = this.channel.receive(frame.data, this.multipart);
    if (!data) return;
    if (data.type !== 'response' && data.type !== 'event') return reject();
    return data;
  }
  *packets(value: RelayMessage) {
    if (!this.channel) throw Error('尚未与主机建立加密连接');
    for (const params of this.channel.boxes(value, this.multipart))
      yield { type: 'request', method: secureVersion, id: 'data', params };
  }
  wrap(value: RelayMessage) {
    if (!this.channel) throw Error('手机尚未与 Mac 建立加密连接');
    const params = this.channel.seal(value);
    return { type: 'request', method: secureVersion, id: 'data', params };
  }
}

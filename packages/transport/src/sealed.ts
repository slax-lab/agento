import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray, toByteArray } from 'base64-js';
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import type { RelayMessage } from './protocol';

export const secureVersion = 'ac2';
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
  constructor(pair: PhoneKey, clientNonce: string, hostNonce: string, host: boolean) {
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
    const raw = strToU8(JSON.stringify(message));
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
  private channel?: SealedChannel;
  constructor(private pair: PhoneKey, private random: () => string) {}
  get started() { return !!this.nonce; }
  reset() { this.nonce = undefined; this.channel = undefined; }
  hello() {
    this.reset();
    this.nonce = this.random();
    if (!validSecret(this.nonce)) reject();
    return { type: 'request', method: secureVersion, id: 'hello', params: { device: this.pair.deviceId, nonce: this.nonce } };
  }
  receive(frame: RelayMessage) {
    if (frame.type !== 'event' || frame.event !== secureVersion || !this.nonce) return reject();
    if (!this.channel) {
      const candidate = new SealedChannel(this.pair, this.nonce, frame.data?.nonce, false);
      if (candidate.open(frame.data.box).type !== 'welcome') return reject();
      this.channel = candidate;
      return { type: 'welcome' };
    }
    const data = this.channel.open(frame.data);
    if (data.type !== 'response' && data.type !== 'event') return reject();
    return data;
  }
  wrap(value: RelayMessage) {
    if (!this.channel) throw Error('手机尚未与 Mac 建立加密连接');
    const params = this.channel.seal(value);
    return { type: 'request', method: secureVersion, id: 'data', params };
  }
}

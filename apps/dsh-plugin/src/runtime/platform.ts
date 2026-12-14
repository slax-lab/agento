import type { Socket } from '@agento/core/kimi';
import { Environment } from './environment.mjs';
import { version } from '../../manifest.json';

// The bundle factory creates this binding afresh for each plugin activation.
let env: Environment;
export function init(
  onEvent: (kind: string, value: any) => void,
  system: (args: any) => any,
  invoke: (method: string, params: any) => Promise<any>,
) {
  return (env = new Environment(onEvent, system, invoke, version));
}
export function platform() {
  if (!env || env.closed) throw Error('插件已停用');
  return env;
}
export async function platformCall<T = any>(kind: string, p: any = {}): Promise<T> {
  return platform().call(kind, p) as Promise<T>;
}
export function emit(kind: string, value: any) {
  env.emit(kind, value);
}
export function socket(url: string, headers: Record<string, string>, relay = false): Socket {
  return platform().socket(url, headers, relay) as unknown as Socket;
}
export function qoderStream(
  path: string,
  deviceId: string | undefined,
  onEvent: (chunk: string) => void,
  onClose: (message: string) => void,
  onOpen: () => void,
) {
  return platform().qoder.stream(path, deviceId, onEvent, onClose, onOpen);
}

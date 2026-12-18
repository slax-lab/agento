import { createRequire } from 'node:module';
const load = createRequire(import.meta.url);

function system(args) {
  const result = JSON.parse(load('./system.node')(JSON.stringify(args)));
  if (result.error) throw Error(result.error);
  return result;
}

export class PluginRuntime {
  constructor(onEvent, onExit, phone) {
    this.onExit = onExit;
    this.pending = new Set();
    this.engine = load('./engine.cjs')((kind, data) => {
      if (!this.closing) onEvent(kind, data);
    }, system, phone);
  }
  call(method, params = {}) {
    if (this.closing) return Promise.reject(Error('插件已停用'));
    return new Promise((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(Error('插件已停用'));
      };
      this.pending.add(cancel);
      const timer = setTimeout(
        () => {
          this.pending.delete(cancel);
          reject(Error('操作超时，请先检查当前状态'));
        },
        method === 'verify' ? 705000 :
          method === 'newWorktree' && Array.isArray(params.additionalDirs)
            ? 105000 + Math.min(params.additionalDirs.length, 64) * 85000 : 105000,
      );
      this.engine
        .call(method, params)
        .then(resolve, reject)
        .finally(() => {
          clearTimeout(timer);
          this.pending.delete(cancel);
        });
    });
  }
  close() {
    if (!this.closing) {
      this.closing = Promise.resolve()
        .then(() => this.engine.close())
        .finally(() => this.onExit());
      for (const cancel of this.pending) cancel();
      this.pending.clear();
    }
    return this.closing;
  }
}

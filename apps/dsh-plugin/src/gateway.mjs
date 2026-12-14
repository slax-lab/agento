// Expose the same typed endpoint in the Web gateway's Cordis realm. The host
// controller still owns every DSH operation outside the plugin's session IDs.
export const inject = ['agentConnect'];
function install(ctx, namespace, { native, routes }) {
  const serviceKey = namespace === 'sessionStatus' ? namespace : namespace + 'Controller';
  // Inherit the Cordis service binding so each call sees its own ctx.invocation.
  // A plain object or an arrow method loses the caller's identity on DSH 0.3.
  const endpoint = Object.create(native);
  Object.defineProperty(endpoint, 'typertRemote', {
    value: Object.freeze({ service: endpoint, serviceKey, namespace }),
  });
  for (const method of Object.getOwnPropertyNames(Object.getPrototypeOf(native))) {
    if (method === 'constructor' || typeof native[method] !== 'function') continue;
    const route = routes[method];
    Object.defineProperty(endpoint, method, {
      configurable: true,
      value(...args) {
        const invocation = this.ctx?.invocation;
        const principal = invocation?.peer?.principal;
        if (principal && principal.kind !== 'owner') {
          // Let DSH filter the native list, search and streams for this peer.
          // Never mix the desktop owner's Agent sessions into those results.
          const controller = native.ctx.extend({ invocation }).get(serviceKey);
          return controller[method](...args);
        }
        const original = (...params) => native[method](...params);
        return route ? route(original, ...args) : original(...args);
      },
    });
  }
  ctx.provide(serviceKey, endpoint);
}

export function apply(ctx) {
  ctx.inject?.(['agentConnectReading'], c => install(c, 'sessionStatus', c.agentConnectReading));
  ctx.provide('workspaceChanges', ctx.agentConnect.changes);
  const originalFiles = ctx.agentConnect.files;
  ctx.provide(
    'workspaceFiles',
    new Proxy(
      {},
      {
        get(_, key) {
          const value = originalFiles[key];
          if (key === 'stat')
            return (scope, ...args) => {
              if (scope?.sessionId?.startsWith('agent-connect-')) throw Error('远端文件不能使用本机路径打开');
              return originalFiles.stat(scope, ...args);
            };
          return typeof value === 'function' ? value.bind(originalFiles) : value;
        },
      },
    ),
  );
  for (const name of ['session', 'workspace']) install(ctx, name, ctx.agentConnect[name]);
}

// Keep all module state and timers private to one DSH activation, including
// reconnects that are still pending when the plugin is unloaded.
module.exports = function makeEngine(...args) {
  const timers = new Set();
  let disposed = false;
  const clearTimeout = (timer) => {
    timers.delete(timer);
    globalThis.clearTimeout(timer);
  };
  const clearInterval = clearTimeout;
  const setTimeout = (fn, ms, ...values) => {
    if (disposed) return;
    const timer = globalThis.setTimeout(() => {
      timers.delete(timer);
      fn(...values);
    }, ms);
    timers.add(timer);
    return timer;
  };
  const setInterval = (fn, ms, ...values) => {
    if (disposed) return;
    const timer = globalThis.setInterval(fn, ms, ...values);
    timers.add(timer);
    return timer;
  };
  function release() {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
  }
  function loadEngine() {
    /* BUNDLE */
    return ACEngine;
  }
  try {
    const engine = loadEngine().activate(...args);
    return {
      call: engine.call,
      async close() {
        try {
          await engine.close();
        } finally {
          release();
        }
      },
    };
  } catch (error) {
    release();
    throw error;
  }
};

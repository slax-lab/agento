import React, { useCallback, useState, useEffect, useRef } from 'react';
export async function rpc(name, input = {}, signal) {
  const res = await fetch('/api/agent-connect/' + name, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok) throw Error('请求失败（' + res.status + '）');
  const result = await res.json();
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}
export function useRequest(endpoint, params, poll) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const life = useRef(),
    serial = useRef(0);
  const key = JSON.stringify(params);
  const load = useCallback(async (input = {}, background = false) => {
    const signal = life.current?.signal,
      seq = ++serial.current;
    if (!background) setBusy(true);
    try {
      const value = await rpc(endpoint, { ...JSON.parse(key), ...input }, signal);
      if (!signal?.aborted && seq === serial.current) {
        setData(value);
        setError('');
      }
      return value;
    } catch (e) {
      if (!signal?.aborted && seq === serial.current) setError(e.message);
    } finally {
      if (!signal?.aborted && seq === serial.current) setBusy(false);
    }
  }, [endpoint, key]);
  useEffect(() => {
    const c = new AbortController();
    life.current = c;
    queueMicrotask(() => {
      if (c.signal.aborted) return;
      setData(null);
      void load();
    });
    return () => c.abort();
  }, [load]);
  const interval = data && !busy && !error && poll?.(data);
  useEffect(() => {
    if (!interval) return;
    let timer,
      disposed = false,
      running = false;
    const schedule = () => {
      clearTimeout(timer);
      if (!disposed && !document.hidden && !running) timer = setTimeout(refresh, interval);
    };
    async function refresh() {
      running = true;
      await load({}, true);
      running = false;
      schedule();
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [interval, load]);
  return { data, busy, error, load };
}
export function Status({ error, busy, data }) {
  return error ? (
    <p className="ac-alert" role="alert">
      {error}
    </p>
  ) : busy && !data ? (
    <p className="ac-muted ac-note" role="status">
      正在读取…
    </p>
  ) : null;
}

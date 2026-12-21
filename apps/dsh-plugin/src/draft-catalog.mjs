// One in-flight read per device, even when a draft is reused or /model opens
// during a prefetch. The engine shares the underlying Kimi model request.
import { sourceAgent } from '@agento/core/agent-profiles';
import { nativeCLIIDs } from '@agento/core/local-launch';
export function draftCatalogs(rpc) {
  const entries = new Map();
  const life = new AbortController();
  function forDevice(device) {
    const deviceId = device.id;
    const previous = entries.get(deviceId);
    if (previous && (previous.pending || previous.until > Date.now())) return previous;
    const entry = { pending: true, choices: previous?.choices, until: 0 };
    entries.set(deviceId, entry);
    const fetch = (modelsOnly) => rpc('tools', { action: 'options', deviceId, ...(modelsOnly && { modelsOnly }) }, life.signal);
    const full = fetch(false);
    // An OpenAPI or config timeout must not hold the model menu hostage.
    const requests = sourceAgent(device)?.startsWith('kimi') ? [fetch(true), full] : [full];
    entry.ready = Promise.any(requests.map(async result => {
      const options = await result;
      if (!options?.models?.length && !(options && nativeCLIIDs.includes(sourceAgent(device)))) throw Error(options?.note || '暂时没有可选模型');
      return options;
    })).then(choices => {
      entry.choices = choices;
      entry.until = choices.models?.length ? Date.now() + 60000 : 0;
    }, e => { entry.error = e.errors[0]?.message || '读取模型失败'; });
    entry.complete = Promise.all([entry.ready, full.catch(() => null)]).then(([, options]) => {
      if (options && entry.choices !== options)
        entry.choices = options.models?.length ? options : { ...options, models: entry.choices?.models || [] };
      entry.pending = false;
    });
    return entry;
  }
  return { forDevice, invalidate(id) { entries.delete(id); }, dispose() { life.abort(); entries.clear(); } };
}

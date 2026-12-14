// The host's ModelSelect and /model both keep their original directory store
// for the lifetime of the blank session. Route that same store to the selected
// Agent's device options, without applying a remote model to the DSH session.
const names = { none: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' };
const defaultId = '__agent_default__';

export function modelProvider(base, model) {
  return model?.group ? base + '/group/' + encodeURIComponent(model.group) : base;
}

// Model ids are opaque (the prefix need not match the provider, e.g. slax-cc).
export function catalogGroups(base, name, models) {
  const groups = new Map();
  for (const m of models) {
    const id = modelProvider(base, m);
    if (!groups.has(id)) groups.set(id, { id, name: m.group || name, models: [] });
    groups.get(id).models.push({
      id: m.id, name: m.name || m.id,
      ...(m.efforts?.length && { reasoning: {
        efforts: m.efforts.map(id => ({ id, name: names[id] || id })),
        defaultEffort: m.defaultEffort || m.efforts[0],
      } }),
    });
  }
  return [...groups.values()];
}

export function draftDirectory(local, draft) {
  let cached, previous, previousCatalog;
  function read() {
    const value = draft.get();
    if (!value.deviceId) return local.store.getSnapshot();
    const catalog = draft.catalog;
    if (previous === value && previousCatalog === catalog) return cached;
    previous = value;
    previousCatalog = catalog;
    const { choices, agent, error } = catalog?.id === value.deviceId ? catalog : {};
    const provider = 'agent-connect/' + value.deviceId;
    const models = choices?.models || [];
    const groups = catalogGroups(provider, agent, models);
    const fallback = models.find(m => m.id === choices?.defaults?.model) || models.find(m => m.isDefault);
    if (choices && !fallback) {
      let general = groups.find(g => g.id === provider);
      if (!general) {
        general = { id: provider, name: agent, models: [] };
        groups.unshift(general);
      }
      general.models.unshift({ id: defaultId, name: '默认模型' });
    }
    const model = value.model || fallback?.id || defaultId;
    const group = groups.find(g => g.models.some(m => m.id === model));
    const picked = group?.models.find(m => m.id === model);
    const requested = value.effort || (model === choices?.defaults?.model && choices.defaults.effort);
    const effort = picked?.reasoning?.efforts.some(e => e.id === requested)
      ? requested : picked?.reasoning?.defaultEffort;
    return cached = {
      current: choices ? { provider: group?.id || provider, model, ...(effort && { reasoningEffort: effort }) } : null,
      groups,
      routable: choices ? !!picked : null, failures: [], pending: null,
      status: error ? 'error' : choices ? 'ready' : 'loading', error: error || null,
    };
  }
  return {
    store: {
      getSnapshot: read,
      subscribe(fn) {
        const stopLocal = local.store.subscribe(() => { if (!draft.get().deviceId) fn(); });
        const stopDraft = draft.subscribe(fn);
        return () => { stopDraft(); stopLocal(); };
      },
    },
    async load() {
      if (!draft.get().deviceId) return local.load();
      await draft.loadCatalog();
      return read();
    },
    async select(selection) {
      const value = draft.get();
      const remote = selection.provider?.startsWith('agent-connect/');
      if (!value.deviceId && !remote) return local.select(selection);
      const group = value.deviceId && read().groups.find(g => g.id === selection.provider);
      const chosen = group?.models.find(m => m.id === selection.model);
      if (!value.deviceId || value.sending || !chosen ||
          (selection.reasoningEffort && !chosen.reasoning?.efforts.some(e => e.id === selection.reasoningEffort))) {
        return { ok: false, error: { code: 'agent-connect/unavailable', message: '选择已失效，请重新选择模型' } };
      }
      draft.select({ ...value, model: chosen.id === defaultId ? undefined : chosen.id, effort: selection.reasoningEffort });
      return { ok: true, value: undefined };
    },
  };
}

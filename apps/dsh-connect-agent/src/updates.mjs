function unwrap(answer) {
  if (!answer.ok) throw Error(answer.error.message);
  return answer.value;
}

export async function checkUpdates(manager, signal) {
  const queue = unwrap(await manager.listBundles({})).filter((p) => p.installed && p.update === 'registry');
  const rows = [];
  async function worker() {
    while (queue.length && !signal.aborted) {
      const { name, version } = queue.shift();
      try {
        const list = unwrap(await manager.listVersions(name, {}));
        if (list.status !== 'listed') throw Error(list.reason);
        if (list.installed !== version) throw Error('安装版本已变化，请重新检查');
        // Same policy as DSH's individual update button.
        const next = list.versions.find(
          (v) => v.bundle && !v.incompatible && v.deprecated === undefined && !v.prerelease,
        );
        if (next)
          rows.push({ name, from: version, to: next.version, registry: list.registry, selected: true });
      } catch (e) {
        rows.push({ name, error: e.message });
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  // The host may unload the client performing the update.
  const self = 'dsh-connect-agent';
  return rows.sort(
    (a, b) => Number(a.name === self) - Number(b.name === self) || a.name.localeCompare(b.name),
  );
}

export async function installUpdates(manager, rows, signal, progress) {
  for (const row of rows) {
    if (!row.selected || !row.to || signal.aborted) continue;
    progress(row.name, { status: '更新中…' });
    try {
      const current = unwrap(await manager.listBundles({})).find((p) => p.name === row.name);
      if (!current?.installed || current.update !== 'registry' || current.version !== row.from)
        throw Error('安装版本已变化，请重新检查');
      if (signal.aborted) return;
      const { result, step, to } = unwrap(
        await manager.updateBundle(row.name, row.to, {
          registry: row.registry,
          requestId: crypto.randomUUID(),
        }),
      );
      if (
        step !== 'install' ||
        to !== row.to ||
        !['applied', 'restart-required'].includes(result.application) ||
        result.error
      )
        throw Error(result.error?.message || '未完成，请在插件详情中处理');
      progress(row.name, {
        status: result.application === 'applied' ? '已更新' : '需重启 DSH',
        selected: false,
      });
    } catch (e) {
      progress(row.name, { status: '', error: e.message, selected: false });
    }
  }
}

// A live self-update may unload this client before the last RPC returns.
// Only remember the requested versions, never re-run a saved operation.
export async function verifyUpdates(manager, targets) {
  const packages = unwrap(await manager.listBundles({}));
  return targets.map(({ name, from, to }) => {
    const current = packages.find((p) => p.name === name);
    if (current?.installed && current.version === to && !current.error)
      return { name, from, to, status: '已安装' };
    return { name, from, to, error: '未确认更新，请在插件详情中核对' };
  });
}

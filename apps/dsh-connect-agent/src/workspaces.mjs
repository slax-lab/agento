// DSH 0.4 follows the workspace's default environment. Its primary
// directory can change, so resolve it again before dispatching a task.
export function workspacePath(registry, workspace) {
  if (!workspace) return;
  const environment = workspace.defaultEnvironmentId;
  return environment == null ? workspace.path : registry.environments.mainDirectory(environment);
}

export function localDirectory(registry, id, expected) {
  const path = workspacePath(registry, registry.get(id));
  if (!path) throw Error('请选择本机工作区');
  // Earlier clients sent the workspace ID in both fields.
  if (expected && expected !== id && expected !== path) throw Error('工作区已变更，请重新选择');
  return path;
}

export function workspaces({ workspaceRegistry: registry }) {
  return registry.list().flatMap((workspace) => {
    const path = workspacePath(registry, workspace);
    return path ? [{ id: workspace.id, path, title: workspace.title }] : [];
  });
}

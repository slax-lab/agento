// Describe exactly what may cross a desktop pairing. Session identity and
// provider are resolved independently on the host, including nested reads.
const routes = new Map<string, (p: any) => object>([
  ['activity', ({ section, cursor }) => ({ section, cursor })],
  ['parent', ({ cursor }) => ({ cursor })],
  ['child', ({ child, cursor }) => ({ child, cursor })],
  ['job', ({ op, id, confirm, process, item }) => {
    if (!['watch', 'stop', 'background'].includes(op) || !id) throw Error('无效的任务操作');
    return { op, id, confirm, process, item };
  }],
]);
export const desktopActivity = (action: string) => routes.has(action);
export function activityRequest(request: any) {
  const action = request?.action;
  const pick = routes.get(action);
  if (!pick) throw Error('未开放该任务操作');
  return { action, ...pick(request) };
}

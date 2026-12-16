const valid = (s, limit) => typeof s === 'string' && s.length <= limit && !!s.trim() && !s.includes('\0');
export const maxMembers = 8;

export function taskPlan({ mode, members, prompt, requestKey }, devices) {
  if (!['wait', 'background', 'cluster'].includes(mode) || !valid(prompt, 180000) ||
      !valid(requestKey, 80) || !Array.isArray(members) || !members.length || members.length > maxMembers ||
      (mode === 'wait' && members.length !== 1) || (mode === 'cluster' && members.length < 2))
    throw Error('请检查任务内容和成员数量');
  // Validate the whole selection before submitting even one job. Retries keep
  // the same per-member key, including two independent roles on one device.
  return members.map(({ deviceId, cwd, model, effort, role = '' }, index) => {
    const target = devices.find(d => d.id === deviceId);
    if (!target?.online || target.reconnecting) throw Error('目标 Agent 不在线，请重新选择');
    if (target.projectless && cwd !== '/') throw Error('该 Agent 自行管理工作区');
    if (!valid(cwd, 4096) || !cwd.startsWith('/')) throw Error('请填写目标设备的绝对路径');
    if (typeof role !== 'string' || role.length > 8000 || role.includes('\0')) throw Error('分工内容无效');
    if ((model !== undefined && !valid(model, 200)) || (effort !== undefined && (!model || !valid(effort, 100)))) throw Error('模型或推理强度无效');
    return {
      deviceId, cwd, ...(model && { model }), ...(effort && { effort }), requestKey: requestKey + '.' + index,
      prompt: role.trim() ? prompt.trim() + '\n\n本次分工\n' + role.trim() : prompt.trim(),
    };
  });
}

export async function dispatchGroup(plan, submit) {
  const results = new Array(plan.length);
  let next = 0;
  async function worker() {
    while (next < plan.length) {
      const index = next++, member = plan[index];
      const { requestKey, deviceId } = member;
      try {
        const result = await submit(member);
        results[index] = { requestKey, deviceId, target: result.conversationId };
      } catch (error) {
        results[index] = { requestKey, deviceId, error: error.message || '派发状态未确认' };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, plan.length) }, worker));
  return results;
}

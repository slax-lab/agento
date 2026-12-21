export async function scheduleCommand(ctx, action, p) {
  const service = ctx.get('schedule');
  if (!service) throw Error('该电脑未启用 DSH 定时任务插件');
  const { id, title, prompt, timing, target, patch, expectedUpdatedAt } = p;
  let result;
  switch (action) {
    case 'schedules':
      return service.list({ limit: 100, offset: p.offset ?? 0 });
    case 'createSchedule':
      result = await service.create({ title, prompt, timing, ...(target && { target }) });
      break;
    case 'runSchedule':
      result = await service.run({ id });
      break;
    case 'editSchedule':
    case 'deleteSchedule':
      if (expectedUpdatedAt === undefined) throw Error('请先读取定时任务的更新时间');
      result = await service.edit({
        id,
        expectedUpdatedAt,
        ...(action === 'editSchedule' ? { action: 'update', patch } : { action: 'delete' }),
      });
      break;
    default:
      throw Error('未知定时操作');
  }
  if (result?.code && result.code !== 'schedule_execution_pending')
    throw Error(
      { schedule_conflict: '定时任务已变化，请刷新', schedule_not_found: '定时任务已删除' }[result.code] ||
        result.code,
    );
  return result;
}

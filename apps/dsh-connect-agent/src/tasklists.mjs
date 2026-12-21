import { stages } from './stages.mjs';

export async function catalog(invoke, list) {
  const all = new Map(),
    seen = new Set();
  let token;
  do {
    const result = await invoke([
      'task',
      list ? 'custom_fields' : 'tasklists',
      'list',
      '--as',
      'user',
      '--params',
      JSON.stringify({
        page_size: 100,
        page_token: token,
        ...(list && { resource_type: 'tasklist', resource_id: list }),
      }),
    ]);
    for (const row of result.items || []) {
      if (!row.guid || !row.name || Number(row.archive_msec) > 0) continue;
      if (!list) all.set(row.guid, { id: row.guid, name: row.name });
      else if (row.type === 'single_select') {
        const options = (row.single_select_setting?.options || [])
          .filter((o) => o.guid && o.name && !o.is_hidden)
          .map((o) => ({ id: o.guid, name: o.name }));
        if (options.length) all.set(row.guid, { id: row.guid, name: row.name, options });
      }
    }
    if (!result.has_more) break;
    token = result.page_token;
    if (!token || seen.has(token)) throw Error('飞书分页异常，请刷新清单');
    seen.add(token);
  } while (token);
  return [...all.values()];
}

export function mappingKey(cfg, list) {
  return 'tasklist:' + JSON.stringify([cfg.profile, cfg.account, list]);
}
export function validateMapping(list, fields, input) {
  const base = { id: list.id, name: list.name };
  if (!input.field) return base;
  const field = fields.find((f) => f.id === input.field);
  if (!field) throw Error('清单状态字段已变化，请重新选择');
  const map = {};
  for (const stage of stages) {
    const value = input.map?.[stage];
    if (!value) continue;
    if (!field.options.some((o) => o.id === value)) throw Error('飞书状态选项已变化，请重新选择');
    if (Object.values(map).includes(value)) throw Error('同一飞书状态只能对应一个看板列');
    map[stage] = value;
  }
  if (!Object.keys(map).length) throw Error('请至少映射一个看板列');
  return { ...base, field: field.id, map };
}

export function taskLists(t) {
  return [...new Set((t.tasklists || []).map((x) => x.tasklist_guid).filter(Boolean))].sort();
}

export function taskMapping(b, s) {
  if (!s) return;
  const ids = s.lists || [];
  const maps = ids.map((id) => b.setting(mappingKey(s, id))).filter((m) => m.field);
  return maps.length === 1 ? maps[0] : undefined;
}

export const fieldValue = (t, m) => t.custom_fields?.find((f) => f.guid === m.field)?.single_select_value;
export const customValue = (m, stage) =>
  m?.map?.[stage] ? [{ guid: m.field, single_select_value: m.map[stage] }] : undefined;
export function mappedStage(t, m) {
  const value = m && fieldValue(t, m);
  if (value) return stages.find((s) => m.map[s] === value);
}

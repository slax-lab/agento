export const folderPrefix = 'agent-connect-view/folder/';
export const flatGroup = 'agent-connect-view/all';

export function updateFolders(folders, { action, id, name, sessionId, pinned }, createId) {
  const target = folders.find(f => f.id === id);
  if (action === 'create' || action === 'rename') {
    name = typeof name === 'string' ? name.trim() : '';
    if (!name || name.length > 64 || /[\r\n\t]/.test(name)) throw Error('请输入 1 到 64 个字符的文件夹名称');
    if (folders.some(f => f.name === name && (action === 'create' || f !== target))) throw Error('文件夹名称已存在');
    if (action === 'create') {
      id = createId();
      folders = [...folders, { id, name, pinned: false, members: [], createdAt: new Date().toISOString() }];
      if (!sessionId) return folders;
    }
  }
  if (action === 'move' || action === 'create') {
    if (!sessionId) throw Error('请选择会话');
    if (id !== undefined && !folders.some(f => f.id === id)) throw Error('文件夹不存在');
    return folders.map(f => {
      if (f.id === id) return f.members.includes(sessionId) ? f : { ...f, members: [...f.members, sessionId] };
      return f.members.includes(sessionId) ? { ...f, members: f.members.filter(s => s !== sessionId) } : f;
    });
  }
  if (!target) throw Error('文件夹不存在');
  if (action === 'delete') return folders.filter(f => f !== target);
  if (action === 'rename') return folders.map(f => f === target ? { ...f, name } : f);
  if (action === 'pin' && typeof pinned === 'boolean') return folders.map(f => f === target ? { ...f, pinned } : f);
  throw Error('未知文件夹操作');
}

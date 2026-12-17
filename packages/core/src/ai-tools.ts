export const agentTools = [
  { name: 'list_projects', description: 'List known projects and their device IDs for task routing.', inputSchema: { type: 'object', properties: { deviceId: { type: 'string' } }, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'list_devices', description: 'List connected agent devices, descriptions, access and online status. Only ready devices can receive tasks.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'list_conversations', description: 'List loaded conversations across connected devices. Filter by deviceId or search.', inputSchema: { type: 'object', properties: { deviceId: { type: 'string' }, search: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'read_conversation', description: 'Read a conversation through its connected agent. Does not select it in the desktop UI.', inputSchema: { type: 'object', properties: { conversationId: { type: 'string' } }, required: ['conversationId'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'create_task', description: 'Create a new conversation on one connected device and send a task. Requires task access to be enabled. requestKey prevents duplicate submissions. Tool approvals remain in the UI.', inputSchema: { type: 'object', properties: { deviceId: { type: 'string' }, cwd: { type: 'string' }, prompt: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, reason: { type: 'string', description: 'Why this device and Agent suit this subtask' }, requestKey: { type: 'string' } }, required: ['deviceId', 'cwd', 'prompt', 'requestKey'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'get_task', description: 'Read the status and recent messages of a submitted task.', inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false }, annotations: { readOnlyHint: true } },
] as const;
export class TaskDeduplicator {
  private entries = new Map<string, { input: string; value: Promise<any> }>();
  run(key: string, input: unknown, create: () => Promise<any>, preflight?: () => Promise<void>) {
    if (!key || key.length > 200) throw new Error('requestKey must contain 1–200 characters');
    const serialized = JSON.stringify(input), previous = this.entries.get(key);
    if (previous) { if (previous.input !== serialized) throw new Error('requestKey has already been used for a different task'); return previous.value; }
    if (this.entries.size >= 1000) throw new Error('Task submission limit reached for this app session');
    // Share concurrent checks. Only a failed read-only check can be retried.
    // Once create starts, even a lost response may represent a committed write.
    const ready = preflight ? Promise.resolve().then(preflight).catch(error => {
      this.entries.delete(key);
      throw error;
    }) : Promise.resolve();
    const value = ready.then(create);
    this.entries.set(key, { input: serialized, value });
    return value;
  }
}

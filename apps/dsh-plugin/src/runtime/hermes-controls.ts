import { createHash } from 'node:crypto';
import type { AppStream } from '@agento/core/stdio';
import { list, transcript } from './cloud-history';

type Gateway = Pick<AppStream, 'rpc'> & {
  rewind?: (session:string, turn:string, tail:string, busy:()=>boolean)=>Promise<void>;
};
type Command = 'goal' | 'undo';
const goalVerbs = new Map([
  ['pauseGoal', 'pause'],
  ['resumeGoal', 'resume'],
  ['clearGoal', 'clear'],
]);
const changed = () => Error('Hermes 会话已变化或历史不完整，请刷新后重新选择');

// command.dispatch resolves user shortcuts and skills before built-ins. A
// duplicate or incomplete catalog must never authorize a local shell shortcut.
async function catalog(api: Gateway) {
  const menu = await api.rpc('commands.catalog', {}, 5000);
  const names = list(menu.pairs).map((p) => String(p[0]).toLowerCase());
  const allowed = (name: Command) =>
    !menu.warning && !menu.plugin_discovery_error && !menu.plugin_commands?.[name] &&
    !Object.hasOwn(menu.skills ?? {}, '/'+name) &&
    menu.canon?.['/' + name] === '/' + name &&
    names.filter((n) => n === '/' + name).length === 1 &&
    list(menu.categories).some(
      (c) => c.name === 'Session' && c.pairs.some(([key]: string[]) => key === '/' + name),
    );
  return { goal: allowed('goal'), rollback: allowed('undo') };
}

// The TUI only supplies role and text. Chain user turns so a reused ordinal
// after an undo cannot silently target a different prompt.
export function hermesTurns(rows: unknown) {
  let hash = '';
  return transcript(
    list(rows).map((row) => {
      if (row.role !== 'user') return row;
      hash = createHash('sha256')
        .update(JSON.stringify([hash, row.text ?? row.content]))
        .digest('hex');
      return { ...row, id: 'hermes-' + hash };
    }),
    false,
  );
}

function parseStatus(output: string) {
  if (output.startsWith('No active goal.')) return null;
  const match =
    /^.*?Goal (done )?\((?:(active|paused|parked[^,]*), )?(\d+)\/\d+ turns[^)]*\): ([\s\S]+)$/.exec(output);
  if (!match || (!match[1] && !match[2])) throw Error('无法确认 Hermes 目标状态');
  return {
    objective: match[4],
    turns_used: Number(match[3]),
    status: match[1] ? 'complete' : match[2] === 'active' ? 'active' : 'paused',
  };
}

export class HermesControls {
  private locks = new Set<string>();
  private constructor(
    private api: Gateway,
    readonly flags: { goal: boolean; rollback: boolean },
  ) {}
  static async discover(api: Gateway) {
    const flags = await catalog(api).catch(() => ({ goal: false, rollback: false }));
    return new HermesControls(api, {...flags,rollback:!!api.rewind || flags.rollback});
  }
  assertIdle(id: string) {
    if (this.locks.has(id)) throw Error('Hermes 正在更新会话，请稍后重试');
  }
  private async permit(name: Command) {
    const key = name === 'goal' ? 'goal' : 'rollback';
    if (!this.flags[key] || !(await catalog(this.api))[key])
      throw Error('Hermes 未提供可用的原生 /' + name + ' 命令');
  }
  private dispatch(session_id: string, name: Command, arg: string) {
    return this.api.rpc('command.dispatch', { session_id, name, arg });
  }
  async skills(session_id?: string) {
    const menu = await this.api.rpc('commands.catalog', session_id ? {session_id} : {}, 5000);
    if (menu.warning || menu.plugin_discovery_error) return [];
    const pairs = list(menu.pairs);
    return pairs.flatMap(([key, description]) => {
      if (typeof key !== 'string' || !/^\/[\w.:-]+$/.test(key) ||
          !Object.hasOwn(menu.skills ?? {}, key) || menu.canon?.[key] ||
          Object.hasOwn(menu.plugin_commands ?? {},key.slice(1)) ||
          pairs.filter(([k]) => k.toLowerCase() === key.toLowerCase()).length !== 1) return [];
      return [{name:key.slice(1), description:String(description || '')}];
    });
  }
  async skill(session_id: string, name: string, prompt: string) {
    if (!(await this.skills(session_id)).some(s=>s.name===name)) throw Error('Hermes 技能不可用或存在同名命令');
    const arg = prompt.trimStart().split(/\s+/)[0] === '/'+name ? prompt.trimStart().slice(name.length+1).trimStart() : prompt;
    const result = await this.api.rpc('command.dispatch',{session_id,name,arg});
    if (result?.type !== 'skill' || typeof result.message !== 'string' || !result.message.trim())
      throw Error('Hermes 未返回技能内容，消息未发送');
    return result.message;
  }
  async start(session: string, objective: string) {
    const value = objective.trim();
    if (!value || value.length > 12000 || /^(status|pause|resume|clear|stop|done)$/i.test(value))
      throw Error('请填写具体目标，避免使用 Hermes 的保留命令');
    await this.permit('goal');
    const result = await this.dispatch(session, 'goal', value);
    if (result?.type !== 'send' || result.message !== value) throw Error('Hermes 未确认目标，请检查原生会话');
    return value;
  }
  async status(session: string) {
    await this.permit('goal');
    const r = await this.dispatch(session, 'goal', 'status');
    if (r?.type !== 'exec' || typeof r.output !== 'string') throw Error('Hermes 未返回目标状态');
    return parseStatus(r.output);
  }
  async update(session: string, op: string, text?: string) {
    if (op === 'setGoal') await this.start(session, text || '');
    else {
      const arg = goalVerbs.get(op);
      if (!arg) throw Error('Hermes 仅支持设置、暂停、继续和清除目标');
      await this.permit('goal');
      const ack = await this.dispatch(session, 'goal', arg);
      if (ack?.type !== 'exec') throw Error('Hermes 未确认目标操作');
    }
    const state = await this.status(session);
    if (
      op === 'clearGoal'
        ? state
        : !state ||
          (op === 'setGoal' && state.objective !== text?.trim()) ||
          (op === 'pauseGoal' && state.status !== 'paused') ||
          (op === 'resumeGoal' && state.status !== 'active')
    )
      throw Error('Hermes 目标已变化，请刷新');
    return state;
  }
  async rewind(id: string, session_id: string, turn: string, tail: string, busy: () => boolean) {
    this.assertIdle(id);
    this.locks.add(id);
    try {
      if (this.api.rewind) return await this.api.rewind(session_id, turn, tail, busy);
      await this.permit('undo');
      const read = async () => list((await this.api.rpc('session.history', { session_id })).messages);
      const active = list((await this.api.rpc('session.active_list', {})).sessions).find(
        (s) => s.id === session_id,
      );
      const rows = await read();
      // session.history also shows inherited turns. /undo counts only the
      // current live session, and clamps excess counts to its first message.
      if (active?.session_key !== id || active.message_count !== rows.length || active.status === 'running')
        throw changed();
      const turns = hermesTurns(rows).filter((t) => t.items.some((i) => i.type === 'user_message'));
      const index = turns.findIndex((t) => t.turn_id === turn);
      if (index < 0 || turns.at(-1)?.turn_id !== tail || busy()) throw changed();
      const expected = turns[index].items.find((i) => i.type === 'user_message')?.text;
      const ack = await this.dispatch(session_id, 'undo', String(turns.length - index));
      const remaining = hermesTurns(await read()).filter((t) =>
        t.items.some((i) => i.type === 'user_message'),
      );
      if (
        ack?.type !== 'prefill' ||
        ack.message !== expected ||
        remaining.length !== index ||
        remaining.some((t, i) => t.turn_id !== turns[i].turn_id)
      )
        throw Error('未能确认 Hermes 撤回结果，请刷新会话核对，勿重复提交');
    } finally {
      this.locks.delete(id);
    }
  }
}

import { randomUUID } from 'node:crypto';
import { link, realpath, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// Claude stores abandoned branches in the same JSONL. On rewind the active
// leaf moves without deleting the lines. A subsequent send picks a new leaf.
export function activeTranscript(rows) {
  const nodes = new Map();
  let leaf,
    rewound = false;
  for (const row of rows) {
    if (row.isSidechain) continue;
    if (row.type === 'last-prompt' && row.rewound === true) {
      leaf = row.leafUuid;
      rewound = true;
    } else if (row.uuid && 'parentUuid' in row && row.type !== 'progress') {
      nodes.set(row.uuid, row);
      leaf = row.uuid;
    }
  }
  // Older transcripts may have neither parent links nor rewind markers.
  if (!nodes.size && !rewound) return rows.filter((r) => !r.isSidechain);
  const chain = [];
  while (leaf && nodes.has(leaf)) {
    const row = nodes.get(leaf);
    nodes.delete(leaf);
    chain.push(row);
    leaf = row.parentUuid;
  }
  return chain.reverse();
}

export function transcriptTitle(rows) {
  const chosen = rows.findLast((r) => r.type === 'custom-title' && r.customTitle)?.customTitle;
  const generated = rows.findLast((r) => r.type === 'ai-title' && r.aiTitle)?.aiTitle;
  const title = chosen || generated;
  if (typeof title === 'string') return title.trim().slice(0, 200);
}

// Supply only the current branch to the official SDK. The default file store
// can copy earlier, already rewound siblings before the requested cutoff.
export async function forkTranscript(file, session, rows, turn) {
  if ((await realpath(file)) !== file) throw Error('Claude 会话路径无效');
  const active = activeTranscript(rows);
  const point = turn || active.at(-1)?.uuid;
  const end = active.findIndex((r) => r.uuid === point);
  const first = active.find((r) => r.type === 'user');
  if (
    !first?.cwd?.startsWith('/') ||
    end < 0 ||
    !active.slice(0, end + 1).includes(first) ||
    active[0].parentUuid ||
    active.some((r) => r.sessionId !== session)
  )
    throw Error('分叉位置不在当前 Claude Code 对话中，或会话历史不完整');
  const { forkSession } = await import('@anthropic-ai/claude-agent-sdk');
  const batch = [];
  const result = await forkSession(session, {
    dir: first.cwd,
    upToMessageId: point,
    sessionStore: {
      async load(key) {
        return key.sessionId === session && !key.subpath ? active : null;
      },
      async append(key, entries) {
        if (key.sessionId === session || key.subpath) throw Error('Claude 分叉目标无效');
        batch.push(...entries);
      },
    },
  });
  const child = result.sessionId;
  if (
    !/^[a-f0-9-]{36}$/i.test(child) ||
    child === session ||
    !batch.some((r) => r.type === 'user') ||
    batch.some((r) => r.sessionId !== child)
  )
    throw Error('Claude Code 未返回独立会话');
  const dir = dirname(file),
    target = join(dir, child + '.jsonl');
  const stage = join(dir, '.agento-' + randomUUID());
  try {
    await writeFile(stage, batch.map((row) => JSON.stringify(row) + '\n').join(''), {
      flag: 'wx',
      mode: 0o600,
    });
    await link(stage, target);
  } finally {
    await unlink(stage).catch(() => {});
  }
  return target;
}

export function transcriptMessage(row) {
  if (row.type === 'assistant' || (row.type === 'attachment' && row.attachment?.type === 'goal_status'))
    return row;
  if (row.type !== 'user') return;
  const body = row.message?.content;
  if (typeof body !== 'string') return row;
  if (
    row.isMeta &&
    /^(?:A session-scoped Stop hook is now active with condition:|<local-command-caveat>)/.test(body)
  )
    return;
  const command =
    /^<command-name>\/(goal|compact)<\/command-name>\s*<command-message>\1<\/command-message>\s*<command-args>([\s\S]*)<\/command-args>$/.exec(
      body,
    );
  return command
    ? { ...row, message: { ...row.message, content: ('/' + command[1] + ' ' + command[2]).trim() } }
    : row;
}

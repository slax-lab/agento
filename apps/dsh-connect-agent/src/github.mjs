import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';

const exec = promisify(execFile);
export function githubSettings(input) {
  const repos = [
    ...new Set(
      String(input.repos || '')
        .trim()
        .toLowerCase()
        .split(/[\s,，]+/)
        .filter(Boolean),
    ),
  ];
  if (repos.length > 10 || repos.some((repo) => !/^[-\w]+\/[\w-][.\w-]*$/.test(repo)))
    throw Error('请填写 owner/repo 格式的仓库，最多 10 个');
  if (input.enabled && (!repos.length || !(input.issues || input.reviews)))
    throw Error('请选择仓库和接收范围');
  return {
    repos: repos.join(', '),
    issues: !!input.issues,
    reviews: !!input.reviews,
    enabled: !!input.enabled,
    complete: !!input.complete,
  };
}
export async function githubRead(endpoint, params = {}, signal) {
  const args = ['api', '--hostname', 'github.com', '--method', 'GET', endpoint];
  for (const [k, v] of Object.entries(params)) args.push('-f', k + '=' + v);
  try {
    const { stdout } = await exec('gh', args, {
      signal,
      timeout: 25000,
      maxBuffer: 12 * 1024 * 1024,
      env: {
        ...process.env,
        GH_PROMPT_DISABLED: '1',
        PATH: [process.env.PATH, homedir() + '/.local/bin', '/opt/homebrew/bin', '/usr/local/bin'].join(':'),
      },
    });
    signal?.throwIfAborted();
    return JSON.parse(stdout);
  } catch (e) {
    signal?.throwIfAborted();
    if (e.code === 'ENOENT') throw Error('没有找到 GitHub CLI，请安装 gh');
    throw Error('GitHub 读取失败，请检查 gh 登录、仓库权限和请求额度');
  }
}
export async function githubIdentity(read) {
  const { login, id } = await read('user');
  if (!login || !Number.isSafeInteger(id)) throw Error('请先运行 gh auth login');
  return { login, id };
}
function record(b, cfg, row, repo, pr, existing) {
  const n = row.number;
  if (!Number.isSafeInteger(n) || !row.title?.trim()) throw Error('GitHub 条目格式异常');
  const ref = repo + '#' + n;
  const state = row.merged_at ? 'merged' : row.state;
  const title = row.title.trim().slice(0, 180);
  if (!existing) {
    if (state !== 'open') return;
    b.add(title, String(row.body || '').slice(0, 12000), {
      kind: 'github',
      key: 'github/' + cfg.id + '/' + ref,
      account: cfg.id,
      repo,
      pr,
      number: n,
      name: ref,
      url: 'https://github.com/' + repo + '/' + (pr ? 'pull' : 'issues') + '/' + n,
      summary: title,
      state,
    });
    return;
  }
  const c = b.card(existing.id);
  if (c.source.state === state && c.source.summary === title) return;
  const old = c.source.state;
  if (c.title === c.source.summary) c.title = title;
  Object.assign(c.source, { state, summary: title });
  b.save(c, 'GitHub · ' + ({ merged: '已合并', closed: '已关闭', open: '开放中' }[state] || state));
  if (old === state || c.run?.live || !cfg.complete) return;
  if (pr ? state === 'merged' : state === 'closed') b.move(c, 'done', true);
  else if (state === 'open' && c.stage === 'done') b.move(c, 'todo', true);
}
export async function syncGitHub(b, cfg, read) {
  const { id, login } = await githubIdentity(read);
  if (id !== cfg.id) throw Error('GitHub 账号变化，请重新保存配置');
  const known = new Map(
    b
      .list()
      .filter((c) => c.source?.kind === 'github' && c.source.account === id)
      .map((c) => [c.source.name, c]),
  );
  let failures = 0;
  for (const repo of cfg.repos.split(', ')) {
    for (const pr of [false, true]) {
      if (pr ? !cfg.reviews : !cfg.issues) continue;
      const q =
        'repo:' + repo + ' is:open ' + (pr ? 'is:pr review-requested:' : 'is:issue assignee:') + login;
      let page = 1;
      try {
        while (true) {
          const result = await read('search/issues', { q, per_page: 100, page });
          if (!Array.isArray(result.items) || result.incomplete_results) throw Error('查询未完成');
          b.tx(() => {
            for (const row of result.items) {
              if (
                row.repository_url?.toLowerCase() !== 'https://api.github.com/repos/' + repo ||
                !!row.pull_request !== pr
              )
                continue;
              const key = repo + '#' + row.number;
              record(b, cfg, row, repo, pr, known.get(key));
              known.delete(key);
            }
          });
          if (page * 100 >= result.total_count) break;
          if (++page > 10) throw Error('查询超过上限');
        }
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        failures++;
        continue;
      }
      // A missing search hit can be a reassignment, a submitted review or search lag.
      for (const c of known.values()) {
        const s = c.source;
        if (s.pr !== pr || s.repo !== repo || s.state !== 'open') continue;
        try {
          const row = await read('repos/' + repo + '/' + (pr ? 'pulls' : 'issues') + '/' + s.number);
          if (row.number !== s.number || !['closed', 'open'].includes(row.state))
            throw Error('无法确认条目状态');
          b.tx(() => record(b, cfg, row, repo, pr, c));
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          failures++;
        }
      }
    }
  }
  if (failures) throw Error(failures + ' 项同步异常，请检查仓库权限、查询范围或请求额度');
}
export class GitHub {
  constructor(board) {
    this.b = board;
    this.restart();
  }
  stop() {
    clearInterval(this.timer);
    this.life?.abort();
  }
  restart() {
    this.stop();
    this.status = {};
    this.sync = null;
    const cfg = this.b.setting('github');
    if (!cfg.enabled) return;
    this.life = new AbortController();
    const { signal } = this.life,
      status = this.status;
    let busy = false;
    this.sync = async () => {
      if (busy || signal.aborted) return;
      busy = true;
      status.github = '同步中';
      try {
        await syncGitHub(this.b, cfg, (path, p) => githubRead(path, p, signal));
        status.github = '已同步 · ' + new Date().toTimeString().slice(0, 5);
      } catch (e) {
        status.github = e.message;
      } finally {
        busy = false;
      }
    };
    void this.sync();
    this.timer = setInterval(this.sync, 300000);
  }
}

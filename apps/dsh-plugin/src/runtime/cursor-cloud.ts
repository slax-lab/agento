import { createHash } from 'node:crypto';
import { textAttachments, type SendOptions } from '@agento/core/agent';
import { artifactLimit } from '@agento/core/artifacts';
import { repositoryRoots } from '@agento/core/repositories';
import type { NativeRequest } from '@agento/core/session-native';
import { list } from './cloud-history';

type Request = (path: string, body?: object, cwd?: string, timeout?: number, method?: string) => Promise<any>;
const fileKey = (agent: string, row: any) =>
  createHash('sha256')
    .update(JSON.stringify([agent, row.path, row.sizeBytes, row.updatedAt]))
    .digest('hex');

export function cursorPrompt(text: string, options: SendOptions) {
  const images = [];
  for (const a of options.attachments || []) {
    if (a.text != null) continue;
    if (!a.data || !/^image\/(png|jpeg|gif|webp)$/.test(a.mime))
      throw Error('Cursor 支持 PNG、JPEG、GIF、WebP 和文本附件');
    if (Buffer.byteLength(a.data, 'base64') > 15 * 1024 * 1024) throw Error('Cursor 单张图片不能超过 15 MB');
    images.push({ data: a.data, mimeType: a.mime });
  }
  if (images.length > 5) throw Error('Cursor 每条消息最多发送 5 张图片');
  const body = text + textAttachments(options);
  if (!body.trim() && !images.length) throw Error('请输入消息或添加附件');
  return { text: body.trim() ? body : '请查看附件', ...(images.length && { images }) };
}

export function runOptions(text: string, options: SendOptions) {
  return {
    prompt: cursorPrompt(text, options),
    ...(options.model && { model: { id: options.model } }),
    ...(options.plan != null && { mode: options.plan ? 'plan' : 'agent' }),
  };
}

export function cursorLaunch(cwd: string, text: string, options: SendOptions) {
  return { ...runOptions(text, options), repos: repositoryRoots(cwd, options.workspaceRoots) };
}

export function cursorUsage(value: any) {
  const t = value?.totalUsage;
  if (
    !t ||
    ![t.inputTokens, t.outputTokens, t.cacheReadTokens, t.cacheWriteTokens, t.totalTokens].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw Error('Cursor 未返回完整用量');
  const total = {
    inputTokens: t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens,
    outputTokens: t.outputTokens,
    cachedInputTokens: t.cacheReadTokens,
    cacheWriteInputTokens: t.cacheWriteTokens,
    totalTokens: t.totalTokens,
  };
  return {
    total,
    input: total.inputTokens,
    output: total.outputTokens,
    cached: total.cachedInputTokens,
    runs: list(value.runs).length,
  };
}

export function cursorBranches(run: any) {
  return list(run?.git?.branches || []).map((b) => ({
    name: [b.repoUrl, b.branch].filter(Boolean).join(' · '),
    description: b.prUrl || (b.branch ? '已推送分支' : '尚未推送'),
  }));
}

async function download(link: any, size: number, lifetime: AbortSignal) {
  // Cursor gives us a short-lived S3 link. Never put the link or API credentials
  // in the relay payload, UI, logs, or a redirect.
  try {
    const url = new URL(link.url);
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !/(^|\.)s3([.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(url.hostname) ||
      !(Date.parse(link.expiresAt) > Date.now())
    )
      throw Error();
    const response = await fetch(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([lifetime, AbortSignal.timeout(30000)]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Error();
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response.body as any) {
      length += chunk.length;
      if (length > size || length > artifactLimit) throw Error();
      chunks.push(Buffer.from(chunk));
    }
    if (length !== size) throw Error();
    return {
      dataBase64: Buffer.concat(chunks).toString('base64'),
      mime: response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream',
    };
  } catch {
    throw Error('Cursor 产物链接失效或内容已变更，请刷新列表');
  }
}

export async function cursorNative(
  http: Request,
  id: string,
  path: string,
  req: NativeRequest,
  lifetime: AbortSignal,
) {
  if (req.op === 'usage') {
    const result = await http(path + '/usage').catch((e) => {
      if (e.message.includes('403')) throw Error('当前 Cursor 账号尚未开放用量查询');
      throw e;
    });
    return cursorUsage(result);
  }
  if (req.op === 'branches') {
    const runs = await http(path + '/runs?limit=1');
    return { rows: cursorBranches(list(runs.items)[0]) };
  }
  if (!['artifacts', 'artifactBytes'].includes(req.op)) throw Error('Cursor 未提供此会话操作');
  const rows = list((await http(path + '/artifacts')).items).filter(
    (a) =>
      typeof a?.path === 'string' &&
      !a.path.startsWith('/') &&
      !/[\\\x00-\x1f]/.test(a.path) &&
      a.path.split('/').every((p: string) => p && p !== '.' && p !== '..') &&
      Number.isSafeInteger(a.sizeBytes) &&
      a.sizeBytes >= 0,
  );
  if (req.op === 'artifacts')
    return {
      rows: rows.map((a) => ({
        id: fileKey(id, a),
        name: a.path.split('/').at(-1),
        description:
          a.path +
          ' · ' +
          Math.ceil(a.sizeBytes / 1024) +
          ' KB' +
          (a.sizeBytes > artifactLimit ? ' · 超过 8 MB 预览上限' : ''),
        download: a.sizeBytes <= artifactLimit,
      })),
    };
  const a = rows.find((a) => fileKey(id, a) === req.id);
  if (!a || a.sizeBytes > artifactLimit) throw Error('请从当前会话重新选择产物');
  const link = await http(path + '/artifacts/download?path=' + encodeURIComponent(a.path));
  return download(link, a.sizeBytes, lifetime);
}

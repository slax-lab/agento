import { posix } from 'node:path';
import { artifactPath, codexDeliveryPath } from '@agento/core/artifacts';
export const mime = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
export const textBlock = (text) => ({ type: 'text', text });

// DSH's Markdown /api/file is local to the host. A path in an imported
// message belongs to its originating workspace, even on a same-named Mac.
function destination(raw, cwd) {
  if (/^(?:https?:|data:|blob:|\/\/)/i.test(raw)) return;
  try {
    let value;
    if (/^(?:dsh-app:\/\/app)?\/?api\/file\?/i.test(raw)) {
      value = new URL(raw, 'https://dsh.invalid/').searchParams.get('path');
    } else {
      value = decodeURIComponent(
        raw
          .split(/[?#]/, 1)[0]
          .replace(/^file:\/\/(?=\/)/i, '')
          .replace(/\\([() ])/g, '$1'),
      );
    }
    if (!value || value.includes('\\')) return null;
    const path = artifactPath(cwd, value);
    const mediaType = mime[posix.extname(path).slice(1).toLowerCase()];
    return typeof mediaType === 'string' ? { path, mediaType } : null;
  } catch {
    return null;
  }
}

// Leave code, ordinary links and actual web images alone. Inline Markdown
// destinations include angle-quoted paths, escapes and a balanced () pair.
export function imageParts(text, cwd, onLink) {
  if (!text.includes(onLink ? '[' : '![')) return;
  const pattern =
    /^(?: {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[\t ]*$|(?![\s\S]))|(`+)[^`\n]*?\2|\\.|!?\[([^\]\n]{0,512})\]\(\s*(?:<([^<>\n]+)>|((?:\\.|[^\\()\s]|\([^()\n]*\))+))(?:[ \t]+["'][^"'\n]*["'])?\s*\)/gm;
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match[3] === undefined) continue;
    const raw = match[4] ?? match[5];
    const inline = match[0].startsWith('!');
    if (!inline && !onLink) continue;
    // A normal link is only a receipt. Do not fetch it on history replay.
    if (onLink && raw.startsWith('/')) {
      try {
        const path = decodeURIComponent(raw.split(/[?#]/, 1)[0].replace(/\\([() ])/g, '$1'));
        if (codexDeliveryPath(path) && (!cwd || !path.startsWith(cwd + '/'))) {
          onLink(path);
          if (inline) {
            if (last < match.index) parts.push(textBlock(text.slice(last, match.index)));
            parts.push(textBlock(match[0].slice(1)));
            last = match.index + match[0].length;
          }
          continue;
        }
      } catch {
        /* malformed URL */
      }
    }
    if (!inline) continue;
    const target = destination(raw, cwd);
    if (target === undefined) continue;
    if (last < match.index) parts.push(textBlock(text.slice(last, match.index)));
    parts.push({ target, alt: match[3], link: match[0].slice(1) });
    last = match.index + match[0].length;
  }
  if (!parts.length) return;
  if (last < text.length) parts.push(textBlock(text.slice(last)));
  return parts;
}

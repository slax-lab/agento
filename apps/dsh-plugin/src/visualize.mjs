import { artifactPath } from '@agento/core/artifacts';

const opener = '\uE200visualize\uE202';
const closer = '\uE201';

// Keep the original message in the provider cache. Only the DSH markdown view
// uses a language-specific fence, so the preview stays between the paragraphs
// that introduced it and the instructions that follow it.
export function visualizeMarkdown(text, cwd, streaming = false) {
  if (!text.includes('\uE200')) return text;
  let fence;
  return text.split('\n').map((line, index, lines) => {
    const code = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (code) {
      if (!fence) fence = code[1];
      else if (code[1].startsWith(fence) && !code[2].trim()) fence = undefined;
      return line;
    }
    if (fence || !/^ {0,3}\uE200/.test(line)) return line;
    const raw = line.trim();
    if (streaming && index === lines.length - 1 &&
        (opener.startsWith(raw) || (raw.startsWith(opener) && !raw.includes(closer)))) return '';
    if (!raw.startsWith(opener) || !raw.endsWith(closer)) return line;
    let spec;
    try { spec = JSON.parse(raw.slice(opener.length, -1)); }
    catch { return '无法预览 · 图表描述无效'; }
    const path = spec?.path;
    if (typeof path !== 'string' || path.length > 8192 || /[\x00-\x1f\\\u2028\u2029]/.test(path) ||
        !/\.html?$/i.test(path)) return '无法预览 · 需要 HTML 文件';
    try {
      const file = artifactPath(cwd, path);
      return '~~~agent-connect-visualize' + (spec.mode === 'wide' ? ' wide' : '') + '\n' + file + '\n~~~';
    } catch {
      return '无法预览 · 文件不在当前项目内';
    }
  }).join('\n');
}

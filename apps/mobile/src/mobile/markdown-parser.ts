import { markdownBlocks } from './presentation';

export type Block = { type: 'heading'; level: number; text: string } | { type: 'paragraph'; text: string } | { type: 'list'; rows: { marker: string; text: string; indent: number }[] } | { type: 'quote'; text: string } | { type: 'table'; rows: string[][] } | { type: 'rule' } | { type: 'code'; language: string; text: string };
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const listRow = (line: string) => { const m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/); if (!m) return null; const task = m[3].match(/^\[( |x|X)\]\s+(.*)$/); return { indent: Math.min(4, Math.floor(m[1].length / 2)), marker: task ? (task[1] === ' ' ? '☐' : '☑') : /\d/.test(m[2]) ? m[2] : '•', text: task ? task[2] : m[3] }; };
export function parseBlocks(text: string): Block[] {
  const out: Block[] = [];
  for (const b of markdownBlocks(text)) {
    if (b.type === 'code') { out.push(b); continue; }
    const lines = b.text.split('\n'); let i = 0, para: string[] = [];
    const flush = () => { if (para.length) { out.push({ type: 'paragraph', text: para.join('\n') }); para = []; } };
    while (i < lines.length) {
      const line = lines[i], t = line.trim();
      if (!t) { flush(); i++; continue; }
      if (i + 1 < lines.length && t.includes('|') && /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(lines[i + 1].trim())) {
        flush(); const rows = [cells(t)]; i += 2; while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++])); out.push({ type: 'table', rows }); continue;
      }
      if (/^([-*_])\1{2,}$/.test(t)) { flush(); out.push({ type: 'rule' }); i++; continue; }
      const h = t.match(/^(#{1,6})\s+(.+)$/); if (h) { flush(); out.push({ type: 'heading', level: h[1].length, text: h[2] }); i++; continue; }
      const first = listRow(line);
      if (first) {
        flush();
        const rows = [first];
        while (++i < lines.length) {
          const row = listRow(lines[i]);
          if (!row) break;
          rows.push(row);
        }
        out.push({ type: 'list', rows }); continue; }
      if (t.startsWith('>')) { flush(); const q = []; while (i < lines.length && lines[i].trim().startsWith('>')) q.push(lines[i++].trim().replace(/^>\s?/, '')); out.push({ type: 'quote', text: q.join('\n') }); continue; }
      para.push(line); i++;
    }
    flush();
  }
  return out;
}

// A blank line outside a code fence seals all preceding blocks. Reparse
// only the open suffix while streaming, and reset on edits or rollbacks.
export function createMarkdownParser() {
  let prefix = '', complete: Block[] = [];
  return (text: string): Block[] => {
    if (!text.startsWith(prefix)) { prefix = ''; complete = []; }
    let fenced = false, end = prefix.length;
    for (let start = end; start < text.length;) {
      const newline = text.indexOf('\n', start);
      if (newline < 0) break;
      const line = text.slice(start, newline).trim();
      if (line.startsWith('```')) fenced = !fenced;
      if (!fenced && !line) end = newline + 1;
      start = newline + 1;
    }
    if (end > prefix.length) {
      complete = complete.concat(parseBlocks(text.slice(prefix.length, end)));
      prefix = text.slice(0, end);
    }
    return end === text.length ? complete : complete.concat(parseBlocks(text.slice(end)));
  };
}

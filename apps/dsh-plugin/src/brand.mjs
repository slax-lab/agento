import opencode from './brand/opencode.svg';
import claude from './brand/claude.png';
import codex from './brand/codex.png';
import deepseek from './brand/deepseek.png';
import kimi from './brand/kimi.png';
import qoder from './brand/qoder.png';

// Official marks (see docs/brand-assets.md), scaled to 32 px.
const marks = { opencode, claude, codex, deepseek, kimi, qoder };
export function brandIcon(provider) {
  const key = String(provider || 'deepseek')
    .replace(/-local$/, '')
    .replace(/-web$/, '')
    .replace(/^dsh$/, 'deepseek');
  return marks[key];
}
// Bonjour hosts end in ".local"; the sidebar tag keeps the readable name only.
export const shortDevice = (name) => String(name || '').replace(/\.local\.?$/i, '');

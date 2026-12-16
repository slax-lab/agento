import opencode from './brand/opencode.svg';
import claude from './brand/claude.png';
import codex from './brand/codex.png';
import deepseek from './brand/deepseek.png';
import kimi from './brand/kimi.png';

// Official marks (see docs/brand-assets.md), scaled to 32 px.
const letter = (value) => 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#515b72"/><text x="16" y="22" text-anchor="middle" fill="white" font-family="system-ui" font-weight="600" font-size="17">' + value + '</text></svg>');
const marks = { qwen: letter('Q'), hermes: letter('H'), openclaw: letter('OC'), ahp: letter('AH'), workbuddy: letter('W'), 'workbuddy-pc': letter('W'), 'opencode-server': opencode, opencode, claude, codex, deepseek, kimi };
export function brandIcon(provider) {
  const key = String(provider || 'deepseek')
    .replace(/-local$/, '')
    .replace(/-web$/, '')
    .replace(/^dsh$/, 'deepseek');
  return marks[key];
}
// Bonjour hosts end in ".local"; the sidebar tag keeps the readable name only.
export const shortDevice = (name) => String(name || '').replace(/\.local\.?$/i, '');

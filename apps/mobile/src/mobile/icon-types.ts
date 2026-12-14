import type { SFSymbol } from 'sf-symbols-typescript';
import type { AndroidSymbol } from 'expo-symbols';

// One place maps the app's icon names to SF Symbols and Material Symbols.
export const icons = {
  compose: ['square.and.pencil', 'edit_square'], search: ['magnifyingglass', 'search'], more: ['ellipsis', 'more_horiz'],
  filter: ['line.3.horizontal.decrease', 'filter_list'], devices: ['desktopcomputer', 'computer'], chat: ['bubble.left.and.bubble.right', 'forum'],
  folder: ['folder', 'folder'], chevron: ['chevron.right', 'chevron_right'], down: ['chevron.down', 'expand_more'], up: ['arrow.up', 'arrow_upward'],
  stop: ['stop.fill', 'stop'], plus: ['plus', 'add'], close: ['xmark', 'close'], check: ['checkmark', 'check'], copy: ['doc.on.doc', 'content_copy'],
  quote: ['text.quote', 'format_quote'], edit: ['pencil', 'edit'], trash: ['trash', 'delete'], archive: ['archivebox', 'archive'], fork: ['arrow.triangle.branch', 'call_split'],
  read: ['envelope.open', 'drafts'], unread: ['envelope.badge', 'mark_email_unread'], share: ['square.and.arrow.up', 'share'], refresh: ['arrow.clockwise', 'refresh'],
  photo: ['photo', 'image'], file: ['doc', 'description'], paperclip: ['paperclip', 'attach_file'], camera: ['camera', 'photo_camera'], qr: ['qrcode.viewfinder', 'qr_code_scanner'],
  sparkles: ['sparkles', 'auto_awesome'], target: ['scope', 'adjust'], plan: ['list.bullet.clipboard', 'checklist'], brain: ['brain', 'psychology'],
  shield: ['checkmark.shield', 'verified_user'], cpu: ['cpu', 'memory'], mode: ['dial.medium', 'tune'], mcp: ['puzzlepiece.extension', 'extension'],
  terminal: ['apple.terminal', 'terminal'], doc: ['doc.text', 'article'], globe: ['globe', 'language'], magnify: ['magnifyingglass', 'search'], lightbulb: ['lightbulb', 'lightbulb'],
  person2: ['person.2', 'group'], checklist: ['checklist', 'checklist'], wrench: ['wrench.and.screwdriver', 'build'], display: ['display', 'desktop_windows'],
  warning: ['exclamationmark.triangle', 'warning'], hand: ['hand.raised', 'back_hand'], question: ['questionmark.bubble', 'help'], clock: ['clock', 'schedule'],
  bolt: ['bolt', 'bolt'], gauge: ['gauge.with.dots.needle.33percent', 'speed'], link: ['link', 'link'], wifiSlash: ['wifi.slash', 'wifi_off'], info: ['info.circle', 'info'],
  arrowDown: ['arrow.down', 'arrow_downward'], branch: ['point.3.connected.trianglepath.dotted', 'account_tree'], code: ['chevron.left.forwardslash.chevron.right', 'code'],
  pin: ['pin', 'push_pin'], rectangleStack: ['rectangle.stack', 'layers'], phone: ['iphone', 'smartphone'], logout: ['rectangle.portrait.and.arrow.right', 'logout'],
} as const satisfies Record<string, readonly [SFSymbol, AndroidSymbol]>;
export type IconName = keyof typeof icons;

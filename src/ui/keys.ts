/** Keyboard shortcuts inside the panel (the global ones live in manifest commands). */
export type KeyAction =
  | { type: 'space'; index: number }
  | { type: 'search' }
  | { type: 'new-tab' }
  | { type: 'help' }
  | { type: 'move-focus'; delta: 1 | -1 };
type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>;

export const SHORTCUTS: [string, string][] = [
  ['Ctrl / Alt + 1〜8', 'n番目のSpaceへ切り替え'],
  ['Ctrl / Alt + 9', '最後のSpaceへ切り替え'],
  ['/ または ⌘K・Ctrl+K', 'すべてのSpaceを検索（Enterで最初の結果を開く、Escで戻る）'],
  ['Alt + N', '今のSpaceに新しいタブ'],
  ['↑ / ↓', 'タブ・固定の行の間を移動（Enterで開く）'],
  ['Shift+F10 / メニューキー', '選んでいる行の右クリックメニュー'],
  ['Shift / ⌘ + クリック', 'タブ・固定を2つ選んで分割ビューで並べる（Escで解除）'],
  ['?', 'この一覧を表示'],
  ['Alt + Shift + ← / →', '前後のSpace（Chrome全体で有効）'],
  ['Alt + Shift + S', 'パネルを開く・閉じる（Chrome全体で有効）'],
];

/**
 * Maps a keydown to an action. `typing` is true while focus is in a text field: then only the
 * modifier shortcuts apply, so ordinary typing (including "/" and "?") is never taken over.
 * Digits use `code`, because Alt changes `key` on macOS.
 */
export function keyAction(e: Keys, typing: boolean): KeyAction | undefined {
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  if (digit && (e.ctrlKey || e.altKey) && !e.metaKey && !e.shiftKey) return { type: 'space', index: Number(digit[1]) };
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK') return { type: 'search' };
  if (typing) return undefined;
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
  if (plain && e.key === '/') return { type: 'search' };
  if (plain && e.key === '?') return { type: 'help' };
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyN') return { type: 'new-tab' };
  if (plain && !e.shiftKey && e.key === 'ArrowDown') return { type: 'move-focus', delta: 1 };
  if (plain && !e.shiftKey && e.key === 'ArrowUp') return { type: 'move-focus', delta: -1 };
  return undefined;
}

/** 1〜8 pick that Space, 9 always picks the last one (as Chrome does for tabs). */
export function spaceIndex(count: number, index: number): number | undefined {
  if (index === 9) return count > 0 ? count - 1 : undefined;
  return index <= count ? index - 1 : undefined;
}

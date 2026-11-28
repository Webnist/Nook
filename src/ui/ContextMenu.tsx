import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export type MenuAction = { label: string; onSelect?: () => void; children?: MenuEntry[]; disabled?: boolean; danger?: boolean };
export type MenuEntry = MenuAction | { separator: true };
export type MenuState = { title: string; x: number; y: number; items: MenuEntry[]; notes?: string[]; origin?: HTMLElement };

const isSeparator = (e: MenuEntry): e is { separator: true } => 'separator' in e;
/** Drops leading, trailing and doubled separators left behind by conditional items. */
function tidy(items: MenuEntry[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const e of items) if (!isSeparator(e) || (out.length && !isSeparator(out[out.length - 1]))) out.push(e);
  while (out.length && isSeparator(out[out.length - 1])) out.pop();
  return out;
}

/**
 * Right-click menu (also opened from the ⋯ buttons and the ContextMenu key / Shift+F10).
 * Submenus replace the list in place, which suits the narrow side panel.
 * Keyboard: ↑↓ Home End to move, → to open a submenu, ← or Esc to go back, Esc/Tab to close.
 */
export function ContextMenu({ menu, close }: { menu: MenuState; close(): void }) {
  const [stack, setStack] = useState<MenuAction[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const level = stack[stack.length - 1];
  const items = tidy(level?.children ?? menu.items);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    // Keep the whole menu inside the panel; written to the DOM so React's style prop stays the anchor.
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4))}px`;
    el.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [menu, stack]);
  useEffect(() => {
    const off = () => close();
    window.addEventListener('resize', off);
    return () => window.removeEventListener('resize', off);
  }, [close]);
  const back = () => setStack(stack.slice(0, -1));
  const choose = (item: MenuAction) => {
    if (item.children) { setStack([...stack, item]); return; }
    close(); item.onSelect?.();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = [...ref.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const i = list.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); list[(n + list.length) % list.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'ArrowLeft' && stack.length) { e.preventDefault(); back(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (stack.length) back(); else close(); }
    else if (e.key === 'Tab') { e.preventDefault(); close(); }
  };
  return <div className="menu-layer" onMouseDown={e => { if (e.target === e.currentTarget) close(); }} onContextMenu={e => { e.preventDefault(); if (e.target === e.currentTarget) close(); }}>
    <div ref={ref} className="context-menu" style={{ left: menu.x, top: menu.y }} onKeyDown={onKeyDown}>
      {!level && menu.notes && menu.notes.length > 0 && <div className="menu-notes">{menu.notes.map((n, i) => <p key={i} title={n}>{n}</p>)}</div>}
      <div role="menu" aria-label={level?.label ?? menu.title}>
        {level && <button type="button" role="menuitem" className="menu-back" onClick={back}>‹ {level.label}</button>}
        {items.map((item, i) => isSeparator(item)
          ? <div key={i} role="separator" />
          : <button key={i} type="button" role="menuitem" disabled={item.disabled} className={item.danger ? 'danger' : undefined} aria-haspopup={item.children ? 'menu' : undefined}
            onClick={() => choose(item)} onKeyDown={e => { if (e.key === 'ArrowRight' && item.children && !item.disabled) { e.preventDefault(); choose(item); } }}>
            <span>{item.label}</span>{item.children && <span aria-hidden="true">›</span>}
          </button>)}
      </div>
    </div>
  </div>;
}

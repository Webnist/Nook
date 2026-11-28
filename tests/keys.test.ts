import { describe, expect, it } from 'vitest';
import { keyAction, spaceIndex } from '../src/ui/keys';

const key = (key: string, code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey', boolean>> = {}) => ({ key, code, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods });

describe('Panel keyboard shortcuts', () => {
  it('switches Spaces with Ctrl/Alt + digit, even while typing, using the physical key', () => {
    expect(keyAction(key('2', 'Digit2', { ctrlKey: true }), false)).toEqual({ type: 'space', index: 2 });
    expect(keyAction(key('¡', 'Digit1', { altKey: true }), true)).toEqual({ type: 'space', index: 1 });
    expect(keyAction(key('3', 'Digit3', { metaKey: true }), false)).toBeUndefined();
    expect(keyAction(key('3', 'Digit3'), false)).toBeUndefined();
  });
  it('opens search with / or ⌘K / Ctrl+K, but never steals "/" or "?" from a text field', () => {
    expect(keyAction(key('/', 'Slash'), false)).toEqual({ type: 'search' });
    expect(keyAction(key('k', 'KeyK', { metaKey: true }), true)).toEqual({ type: 'search' });
    expect(keyAction(key('k', 'KeyK', { ctrlKey: true }), false)).toEqual({ type: 'search' });
    expect(keyAction(key('/', 'Slash'), true)).toBeUndefined();
    expect(keyAction(key('?', 'Slash', { shiftKey: true }), true)).toBeUndefined();
    expect(keyAction(key('?', 'Slash', { shiftKey: true }), false)).toEqual({ type: 'help' });
  });
  it('maps Alt+N to a new tab and arrows to row focus outside text fields', () => {
    expect(keyAction(key('˜', 'KeyN', { altKey: true }), false)).toEqual({ type: 'new-tab' });
    expect(keyAction(key('ArrowDown', 'ArrowDown'), false)).toEqual({ type: 'move-focus', delta: 1 });
    expect(keyAction(key('ArrowUp', 'ArrowUp'), false)).toEqual({ type: 'move-focus', delta: -1 });
    expect(keyAction(key('ArrowDown', 'ArrowDown'), true)).toBeUndefined();
    expect(keyAction(key('ArrowDown', 'ArrowDown', { shiftKey: true }), false)).toBeUndefined();
  });
  it('picks the nth Space, with 9 meaning the last one', () => {
    expect(spaceIndex(3, 1)).toBe(0); expect(spaceIndex(3, 3)).toBe(2); expect(spaceIndex(3, 4)).toBeUndefined();
    expect(spaceIndex(3, 9)).toBe(2); expect(spaceIndex(12, 9)).toBe(11); expect(spaceIndex(0, 9)).toBeUndefined();
  });
});

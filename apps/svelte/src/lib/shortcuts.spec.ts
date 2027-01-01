import { describe, it, expect } from 'vitest';
import { shortcutKey } from './shortcuts';

function key(key: string, flags: Partial<KeyboardEvent> = {}) {
  return shortcutKey({ key, ...flags } as KeyboardEvent);
}

describe('keyboard shortcuts', () => {
  it('respects native shortcuts, composition and handled keys', () => {
    for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing', 'defaultPrevented']) {
      expect(key('n', { [flag]: true })).toBeUndefined();
    }
    expect(key('?', { shiftKey: true })).toBe('?');
  });

  it('only repeats navigation', () => {
    for (const k of ['j', 'k']) expect(key(k, { repeat: true })).toBe(k);
    for (const k of ['Enter','n','a','?','3','/']) expect(key(k, { repeat: true })).toBeUndefined();
  });
});

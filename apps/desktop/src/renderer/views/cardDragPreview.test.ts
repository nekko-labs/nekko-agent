import { describe, expect, it } from 'vitest';
import { dropAtY, dropSpace, type CardSlot } from './cardDragPreview.js';

// Four 40px cards with 4px between them, under a 30px heading.
const slots: CardSlot[] = ['a', 'b', 'c', 'd'].map((key, i) => ({ key, top: 30 + i * 44, height: 40 }));

describe('card drag preview', () => {
  it('lands before the first card whose middle is below the pointer, else after the last', () => {
    expect(dropAtY(slots, 0)).toEqual({ key: 'a', side: 'before' });
    expect(dropAtY(slots, 49)).toEqual({ key: 'a', side: 'before' });
    expect(dropAtY(slots, 51)).toEqual({ key: 'b', side: 'before' });
    expect(dropAtY(slots, 500)).toEqual({ key: 'd', side: 'after' });
    expect(dropAtY([], 10)).toEqual({ key: null, side: 'after' });
  });

  it('opens the space above the card it lands before, or below the last card', () => {
    expect(dropSpace(slots, 'a', { key: 'c', side: 'before' })).toEqual({ before: 'c' });
    expect(dropSpace(slots, 'a', { key: 'c', side: 'after' })).toEqual({ before: 'd' });
    expect(dropSpace(slots, 'a', { key: 'd', side: 'after' })).toEqual({ before: null });
    expect(dropSpace(slots, 'd', { key: 'a', side: 'before' })).toEqual({ before: 'a' });
  });

  it('opens no space where the drop would leave the card where it is', () => {
    expect(dropSpace(slots, 'b', { key: 'b', side: 'before' })).toBeNull();
    expect(dropSpace(slots, 'b', { key: 'b', side: 'after' })).toBeNull();
    expect(dropSpace(slots, 'b', { key: 'a', side: 'after' })).toBeNull();
    expect(dropSpace(slots, 'b', { key: 'c', side: 'before' })).toBeNull();
    expect(dropSpace(slots, 'd', { key: 'd', side: 'after' })).toBeNull();
  });

  it('opens the space anywhere in a group the card comes from elsewhere', () => {
    expect(dropSpace(slots, 'x', { key: 'a', side: 'before' })).toEqual({ before: 'a' });
    expect(dropSpace(slots, 'x', { key: 'd', side: 'after' })).toEqual({ before: null });
    expect(dropSpace(slots, 'x', { key: null, side: 'after' })).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { bounds, MAX_ZOOM, MIN_ZOOM, reveal, stepZoom, wheelZoom, zoomKey } from './zoom';

describe('stepZoom', () => {
  it('goes to the next level, from a fitted zoom too', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.8);
    expect(stepZoom(0.83, 1)).toBe(1);
    expect(stepZoom(0.83, -1)).toBe(0.8);
  });
  it('stops at the limits', () => {
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });
});

describe('wheelZoom', () => {
  it('zooms in on a negative delta and out on a positive one', () => {
    expect(wheelZoom(1, -5)).toBeCloseTo(Math.exp(0.05));
    expect(wheelZoom(1, 5)).toBeCloseTo(Math.exp(-0.05));
  });
  it('limits one mouse wheel notch, in pixels or lines', () => {
    expect(wheelZoom(1, -500)).toBeCloseTo(Math.exp(0.25));
    expect(wheelZoom(1, 3, 1)).toBeCloseTo(Math.exp(-0.25));
  });
  it('stays within the limits', () => {
    expect(wheelZoom(MAX_ZOOM, -100)).toBe(MAX_ZOOM);
    expect(wheelZoom(MIN_ZOOM, 100)).toBe(MIN_ZOOM);
  });
});

describe('zoomKey', () => {
  const key = (k: string, mods = {}) =>
    zoomKey({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  it('maps plus, equals, minus and zero', () => {
    expect([key('+'), key('='), key('-'), key('0')]).toEqual(['in', 'in', 'out', 'fit']);
    expect(key('I')).toBeNull();
    expect(key('ArrowLeft')).toBeNull();
  });
  it('leaves the browser its own shortcuts', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'])
      for (const k of ['+', '-', '0']) expect(key(k, { [mod]: true })).toBeNull();
  });
});

describe('reveal', () => {
  it('keeps a scroll that already shows the range', () => {
    expect(reveal(100, 400, 150, 300)).toBe(100);
  });
  it('brings the end into view, or the start of a range longer than the pane', () => {
    expect(reveal(0, 400, 500, 600)).toBe(212);
    expect(reveal(0, 400, 500, 1200)).toBe(488);
    expect(reveal(800, 400, 500, 600)).toBe(212);
  });
  it('counts what covers the start of the pane, and never goes below 0', () => {
    expect(reveal(100, 400, 120, 200, 60)).toBe(0);
  });
});

describe('bounds', () => {
  it('is the box around the rectangles', () => {
    expect(
      bounds([
        { x: 1, y: 2, w: 3, h: 4 },
        { x: 10, y: 0, w: 1, h: 1 },
      ]),
    ).toEqual({ x: 1, y: 0, w: 10, h: 6 });
    expect(bounds([])).toBeNull();
  });
});

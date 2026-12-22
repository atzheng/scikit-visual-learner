import { describe, expect, test } from 'vitest';
import { layoutFlow } from './flow';
import type { FlowLink, FlowNode } from './flow';

const node = (id: string, w = 100, h = 40): FlowNode => ({ id, w, h });
const link = (from: string, to: string, more: Partial<FlowLink> = {}): FlowLink => ({
  from,
  to,
  labelW: 0,
  ...more,
});
const WIDE = { w: 2000, h: 2000 };

describe('layoutFlow (svl-waq)', () => {
  test('a tree feeds its consumer left to right, with inputs above one another', () => {
    const l = layoutFlow(
      [node('a'), node('b'), node('f'), node('out')],
      [link('a', 'f'), link('b', 'f'), link('f', 'out', { product: true })],
      WIDE,
    );
    const r = (id: string) => l.nodes.get(id)!;
    expect(l.mode).toBe('spread');
    expect(r('a').x).toBe(r('b').x);
    expect(r('a').y + r('a').h).toBeLessThan(r('b').y);
    expect(r('a').x + r('a').w).toBeLessThan(r('f').x);
    expect(r('f').x + r('f').w).toBeLessThan(r('out').x);
    for (const { points } of l.routes)
      for (let k = 1; k < points.length; k++)
        expect(points[k]![0]).toBeGreaterThanOrEqual(points[k - 1]![0]);
  });

  test('a link past a column goes around the boxes in it', () => {
    const l = layoutFlow(
      [node('a'), node('f'), node('b', 100, 200), node('g')],
      [link('a', 'f'), link('f', 'b'), link('b', 'g'), link('a', 'g')],
      WIDE,
    );
    const long = l.routes[3]!.points;
    for (const id of ['f', 'b']) {
      const r = l.nodes.get(id)!;
      for (let k = 1; k < long.length; k++) {
        const [ax, ay] = long[k - 1]!;
        const [bx, by] = long[k]!;
        expect(
          Math.max(ax, bx) > r.x &&
            Math.min(ax, bx) < r.x + r.w &&
            Math.max(ay, by) > r.y &&
            Math.min(ay, by) < r.y + r.h,
        ).toBe(false);
      }
    }
  });

  test('a narrow pane folds a chain into a column, read downward', () => {
    const nodes = ['x', 'f', 'y', 'g', 'z'].map((id) => node(id, 120, 40));
    const links = [
      link('x', 'f', { input: true }),
      link('f', 'y', { product: true }),
      link('y', 'g', { input: true }),
      link('g', 'z', { product: true }),
    ];
    const l = layoutFlow(nodes, links, { w: 300, h: 700 });
    expect(l.mode).toBe('chain');
    const ys = ['x', 'f', 'y', 'g', 'z'].map((id) => l.nodes.get(id)!.y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(l.width).toBeLessThanOrEqual(300);
  });

  test('a stub leaves the box to the right and joins nothing', () => {
    const l = layoutFlow([node('f')], [{ from: 'f', to: null, labelW: 60 }], WIDE);
    const [a, b] = l.routes[0]!.points;
    expect(a![0]).toBe(l.nodes.get('f')!.x + 100);
    expect(b![0]).toBeGreaterThan(a![0]);
    expect(b![0]).toBeLessThanOrEqual(l.width);
  });
});

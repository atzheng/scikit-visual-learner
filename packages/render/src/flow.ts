// svl-waq: the left-to-right layered layout of the stage (CONTRACTS.md section 8, "Two-pane view"). Pure and
// synchronous: boxes and links in, positions and orthogonal routes out. No wire ever ends left of where it starts,
// and no wire crosses a box it does not start or end at (a link into a box nested inside a node may cross that
// node).

export interface FlowSize {
  w: number;
  h: number;
}
export interface FlowRect extends FlowSize {
  x: number;
  y: number;
}
export interface FlowNode extends FlowSize {
  id: string;
  /** A block over the box (the call's inline values); under it when the box itself stands under another. */
  above?: FlowSize | null;
  /** A line of text under the box (the call's name on a callee card). */
  below?: FlowSize | null;
  /** The node's product is never put under it. */
  noStack?: boolean;
}
/** Where a link meets its node: relative to the node's box. `x` defaults to the edge facing the other end. */
export interface FlowPort {
  x?: number;
  y: number;
  h: number;
}
export interface FlowLink {
  from: string;
  /** Null: a stub, a short wire out of `from` that joins nothing (the object is drawn to the left). */
  to: string | null;
  fromPort?: FlowPort;
  toPort?: FlowPort;
  /** Text on the wire, in px (0: none). */
  labelW: number;
  /** The link is from a call to an object it made: the object may be put under the call. */
  product?: boolean;
  /** The link is an object going into a call's box: the box may be put under the object (`chain`). */
  input?: boolean;
}
export interface FlowRoute {
  points: [number, number][];
  label: { x: number; y: number; anchor: 'start' | 'end' };
}
export interface FlowLayout {
  width: number;
  height: number;
  nodes: Map<string, FlowRect>;
  above: Map<string, FlowRect>;
  below: Map<string, FlowRect>;
  /** One per link, in link order. */
  routes: FlowRoute[];
  mode: FlowMode;
}

/**
 * How far the drawing is folded to fit a narrow pane. `spread`: every box has its own column. `mid`: an object
 * that a later call uses sits under the call that made it. `tight`: every sole product sits under its call.
 * `chain`: also a call whose only input is an object with no other use sits under that object, so a chain of
 * calls (`df["a"].sort_values().to_numpy()`) wraps into one column, read downward.
 */
export type FlowMode = 'spread' | 'mid' | 'tight' | 'chain';

export const FLOW = {
  margin: 16,
  /** Least space between two columns. */
  colGap: 30,
  /** Space between two units of one column. */
  rowGap: 22,
  /** Space between a call and the object put under it (the arrow). */
  stackGap: 28,
  attachGap: 6,
  lane: 8,
  stub: 26,
  /** Zoom at which a mode is good enough and no further folding is tried. */
  goodZoom: 0.85,
};

interface Part {
  node: FlowNode;
  x: number;
  y: number;
}
interface Unit {
  parts: Part[];
  w: number;
  h: number;
  rank: number;
  y: number;
  order: number;
  dummy: boolean;
  /** Neighbour units (dummies included) with the y offsets of the two ports. */
  prev: { u: Unit; at: number; there: number }[];
  next: { u: Unit; at: number; there: number }[];
}

const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length;

/** Least-squares placement of blocks that must not overlap and keep their order (pool adjacent violators). */
function pack(units: Unit[], want: number[]): void {
  const offs: number[] = [];
  let off = 0;
  for (const u of units) {
    offs.push(off);
    off += u.h + FLOW.rowGap;
  }
  const blocks: { sum: number; n: number }[] = [];
  want.forEach((w, i) => {
    const b = { sum: w - offs[i]!, n: 1 };
    while (
      blocks.length &&
      blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.n >= b.sum / b.n
    ) {
      const a = blocks.pop()!;
      b.sum += a.sum;
      b.n += a.n;
    }
    blocks.push(b);
  });
  let i = 0;
  for (const b of blocks) for (let k = 0; k < b.n; k++, i++) units[i]!.y = b.sum / b.n + offs[i]!;
}

function layoutMode(nodes: FlowNode[], links: FlowLink[], mode: FlowMode): FlowLayout {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // 1. which products sit under their call
  const stackedUnder = new Map<string, string>(); // child -> parent
  const stacked = new Set<number>(); // link indexes
  if (mode !== 'spread') {
    const products = new Map<string, number>();
    const incoming = new Map<string, number>();
    const outgoing = new Map<string, number>();
    for (const l of links) {
      if (l.product) products.set(l.from, (products.get(l.from) ?? 0) + 1);
      if (l.to !== null) {
        incoming.set(l.to, (incoming.get(l.to) ?? 0) + 1);
        outgoing.set(l.from, (outgoing.get(l.from) ?? 0) + 1);
      }
    }
    const parents = new Set<string>();
    links.forEach((l, i) => {
      if (l.to === null || incoming.get(l.to) !== 1) return;
      // a box with a block goes one way only: the block is on the side that no arrow uses
      if (byId.get(l.to)!.above && parents.has(l.to)) return;
      if (byId.get(l.from)!.above && stackedUnder.has(l.from)) return;
      const made = l.product === true && !byId.get(l.from)!.noStack && products.get(l.from) === 1;
      const used = mode === 'chain' && l.input === true && outgoing.get(l.from) === 1;
      if (!made && !used) return;
      if (made && mode === 'mid' && !outgoing.has(l.to)) return;
      stackedUnder.set(l.to, l.from);
      parents.add(l.from);
      stacked.add(i);
    });
  }
  // 2. units: a node with what is stacked under it
  const childOf = new Map([...stackedUnder].map(([c, p]) => [p, c]));
  const unitOf = new Map<string, Unit>();
  const units: Unit[] = [];
  const newUnit = (dummy: boolean): Unit => ({
    parts: [],
    w: 0,
    h: dummy ? FLOW.lane : 0,
    rank: 0,
    y: 0,
    order: units.length,
    dummy,
    prev: [],
    next: [],
  });
  const partOf = new Map<string, Part>();
  for (const n of nodes) {
    if (stackedUnder.has(n.id)) continue;
    const u = newUnit(false);
    for (let id: string | undefined = n.id; id !== undefined; id = childOf.get(id)) {
      const m = byId.get(id)!;
      u.w = Math.max(u.w, m.w, m.above?.w ?? 0, m.below?.w ?? 0);
      if (u.parts.length) u.h += FLOW.stackGap;
      const under = stackedUnder.has(id);
      if (m.above && !under) u.h += m.above.h + FLOW.attachGap;
      const part = { node: m, x: 0, y: u.h };
      u.parts.push(part);
      partOf.set(id, part);
      unitOf.set(id, u);
      u.h += m.h;
      if (m.below) u.h += m.below.h;
      if (m.above && under) u.h += FLOW.attachGap + m.above.h;
    }
    // room for the text beside an arrow, which starts at the middle of the column
    for (const i of stacked)
      if (unitOf.get(links[i]!.from) === u && links[i]!.labelW)
        u.w = Math.max(u.w, 2 * (links[i]!.labelW + 6));
    for (const p of u.parts) p.x = (u.w - p.node.w) / 2;
    units.push(u);
  }
  // 3. ranks: longest path, then sources move up to their first consumer
  const between = links.flatMap((l, i) => {
    if (l.to === null || stacked.has(i)) return [];
    const a = unitOf.get(l.from)!;
    const b = unitOf.get(l.to)!;
    return a === b ? [] : [{ l, i, a, b }];
  });
  const out = new Map<Unit, Unit[]>();
  const indeg = new Map<Unit, number>(units.map((u) => [u, 0]));
  for (const { a, b } of between) {
    (out.get(a) ?? out.set(a, []).get(a)!).push(b);
    indeg.set(b, indeg.get(b)! + 1);
  }
  const topo = units.filter((u) => indeg.get(u) === 0);
  for (let k = 0; k < topo.length; k++)
    for (const b of out.get(topo[k]!) ?? []) {
      b.rank = Math.max(b.rank, topo[k]!.rank + 1);
      indeg.set(b, indeg.get(b)! - 1);
      if (indeg.get(b) === 0) topo.push(b);
    }
  const targets = new Set(between.map((e) => e.b));
  for (const u of units)
    if (!targets.has(u) && out.has(u)) u.rank = Math.min(...out.get(u)!.map((b) => b.rank)) - 1;

  // port offsets from the top of the unit
  const portOf = (id: string, port: FlowPort | undefined): { y: number; h: number } => {
    const p = partOf.get(id)!;
    return port ? { y: p.y + port.y, h: port.h } : { y: p.y, h: p.node.h };
  };
  // 4. dummies for links that pass a column
  const chains = new Map<number, Unit[]>();
  const all = [...units];
  for (const { l, i, a, b } of between) {
    const chain: Unit[] = [a];
    for (let r = a.rank + 1; r < b.rank; r++) {
      const d = newUnit(true);
      d.rank = r;
      d.order = a.order + 0.5;
      all.push(d);
      chain.push(d);
    }
    chain.push(b);
    chains.set(i, chain);
    const s = portOf(l.from, l.fromPort);
    const t = portOf(l.to!, l.toPort);
    for (let k = 1; k < chain.length; k++) {
      const p = chain[k - 1]!;
      const q = chain[k]!;
      const at = k === 1 ? s.y + s.h / 2 : FLOW.lane / 2;
      const there = k === chain.length - 1 ? t.y + t.h / 2 : FLOW.lane / 2;
      p.next.push({ u: q, at, there });
      q.prev.push({ u: p, at: there, there: at });
    }
  }
  // 5. columns: order by the neighbours' places, then place
  const nCols = Math.max(0, ...all.map((u) => u.rank)) + 1;
  const cols: Unit[][] = Array.from({ length: nCols }, () => []);
  for (const u of all.sort((a, b) => a.order - b.order)) cols[u.rank]!.push(u);
  const sweep = (order: Unit[][], side: 'prev' | 'next'): void => {
    for (const col of order) {
      const want = new Map<Unit, number>();
      let last = 0;
      for (const u of col) {
        const e = u[side];
        // a unit with no neighbour on this side follows the one above it
        const w = e.length ? mean(e.map((n) => n.u.y + n.there - n.at)) : u.y || last;
        want.set(u, w);
        last = w + u.h;
      }
      const centre = (u: Unit): number => want.get(u)! + u.h / 2;
      col.sort((a, b) => centre(a) - centre(b) || a.order - b.order);
      pack(
        col,
        col.map((u) => want.get(u)!),
      );
    }
  };
  for (const col of cols) {
    let y = 0;
    for (const u of col) {
      u.y = y;
      y += u.h + FLOW.rowGap;
    }
  }
  sweep(cols.slice(1), 'prev');
  sweep(cols.slice(0, -1).reverse(), 'next');
  sweep(cols.slice(1), 'prev');

  // 6. columns' widths and the gaps between them
  const colW = cols.map((c) => Math.max(0, ...c.map((u) => u.w)));
  const fanOut = new Map<string, number>();
  for (const l of links) fanOut.set(l.from, (fanOut.get(l.from) ?? 0) + 1);
  /** A label stands by the source when that is the only wire out of it, else by the target. */
  const atSource = (l: FlowLink): boolean => l.to === null || fanOut.get(l.from) === 1;
  const srcW = new Array<number>(nCols).fill(0);
  const dstW = new Array<number>(nCols).fill(0);
  links.forEach((l, i) => {
    const u = unitOf.get(l.from)!;
    if (l.to === null) {
      srcW[u.rank] = Math.max(srcW[u.rank]!, l.labelW ? l.labelW + 8 : FLOW.stub);
      return;
    }
    if (stacked.has(i) || !l.labelW) return;
    const slack = (colW[u.rank]! - partOf.get(l.from)!.node.w) / 2;
    if (atSource(l)) srcW[u.rank] = Math.max(srcW[u.rank]!, l.labelW + 8 - slack);
    else {
      const t = unitOf.get(l.to)!;
      const s = (colW[t.rank]! - partOf.get(l.to)!.node.w) / 2;
      dstW[t.rank - 1] = Math.max(dstW[t.rank - 1] ?? 0, l.labelW + 8 - s);
    }
  });
  // channels: one vertical run per source port in each gap
  const channels = cols.map(() => new Set<string>());
  for (const { l, i } of between) {
    const chain = chains.get(i)!;
    for (let k = 0; k < chain.length - 1; k++)
      channels[chain[k]!.rank]!.add(`${l.from}/${l.fromPort?.y ?? ''}`);
  }
  const gaps = cols.map((_, c) =>
    Math.max(FLOW.colGap, srcW[c]! + dstW[c]! + FLOW.lane * channels[c]!.size + 14),
  );
  const colX: number[] = [];
  let x = 0;
  for (let c = 0; c < nCols; c++) {
    colX.push(x);
    x += colW[c]! + (c < nCols - 1 ? gaps[c]! : 0);
  }
  const lastStub = srcW[nCols - 1]!;
  let width = x + lastStub;
  const rects = new Map<string, FlowRect>();
  const above = new Map<string, FlowRect>();
  const below = new Map<string, FlowRect>();
  const minY = Math.min(0, ...all.map((u) => u.y));
  const M = FLOW.margin;
  let height = 0;
  for (const u of all) {
    u.y += M - minY;
    height = Math.max(height, u.y + u.h);
    const left = M + colX[u.rank]! + (colW[u.rank]! - u.w) / 2;
    for (const p of u.parts) {
      const n = p.node;
      const r = { x: left + p.x, y: u.y + p.y, w: n.w, h: n.h };
      rects.set(n.id, r);
      if (n.above)
        above.set(n.id, {
          x: left + (u.w - n.above.w) / 2,
          y: stackedUnder.has(n.id)
            ? r.y + r.h + (n.below?.h ?? 0) + FLOW.attachGap
            : r.y - FLOW.attachGap - n.above.h,
          w: n.above.w,
          h: n.above.h,
        });
      if (n.below)
        below.set(n.id, {
          x: left + (u.w - n.below.w) / 2,
          y: r.y + r.h,
          w: n.below.w,
          h: n.below.h,
        });
    }
  }
  width += 2 * M;
  height += M;

  // 7. where on its port each wire starts and ends: ports with several wires spread them in the order of the
  // other ends, a port with one wire meets it level when it can
  interface End {
    link: number;
    lo: number;
    h: number;
    other: number;
    y: number;
  }
  const ends = new Map<string, End[]>();
  const src: End[] = [];
  const dst: End[] = [];
  const centreOf = (id: string, port: FlowPort | undefined): number => {
    const r = rects.get(id)!;
    return port ? r.y + port.y + port.h / 2 : r.y + r.h / 2;
  };
  const end = (id: string, side: string, port: FlowPort | undefined, i: number, other: number) => {
    const r = rects.get(id)!;
    const e: End = {
      link: i,
      lo: r.y + (port?.y ?? 0),
      h: port?.h ?? r.h,
      other,
      y: 0,
    };
    const key = `${id}/${side}/${port?.y ?? ''}`;
    (ends.get(key) ?? ends.set(key, []).get(key)!).push(e);
    return e;
  };
  for (const { l, i } of between) {
    const chain = chains.get(i)!;
    const first = chain.length > 2 ? chain[1]!.y + FLOW.lane / 2 : centreOf(l.to!, l.toPort);
    const last =
      chain.length > 2 ? chain[chain.length - 2]!.y + FLOW.lane / 2 : centreOf(l.from, l.fromPort);
    src[i] = end(l.from, 'out', l.fromPort, i, first);
    dst[i] = end(l.to!, 'in', l.toPort, i, last);
  }
  links.forEach((l, i) => {
    if (l.to === null) src[i] = end(l.from, 'out', l.fromPort, i, centreOf(l.from, l.fromPort));
  });
  for (const list of ends.values()) {
    list.sort((a, b) => a.other - b.other || a.link - b.link);
    list.forEach((e, k) => (e.y = e.lo + (e.h * (k + 1)) / (list.length + 1)));
  }
  const alone = new Set([...ends.values()].filter((l) => l.length === 1).map((l) => l[0]!));
  const level = (e: End, y: number): boolean => y >= e.lo + 3 && y <= e.lo + e.h - 3;
  for (const { i, l } of between) {
    const s = src[i]!;
    const d = dst[i]!;
    if (chains.get(i)!.length > 2) continue;
    if (alone.has(d) && level(d, s.y)) d.y = s.y;
    else if (alone.has(s) && level(s, d.y) && fanOut.get(l.from) === 1) s.y = d.y;
  }

  // 8. routes
  const channelX = (c: number, key: string): number => {
    const keys = [...channels[c]!];
    const k = keys.indexOf(key);
    const lo = M + colX[c]! + colW[c]! + srcW[c]!;
    const hi = M + colX[c + 1]! - dstW[c]!;
    return lo + ((hi - lo) * (k + 1)) / (keys.length + 1);
  };
  const routes: FlowRoute[] = links.map((l, i) => {
    const a = rects.get(l.from)!;
    if (stacked.has(i)) {
      const b = rects.get(l.to!)!;
      const cx = a.x + a.w / 2;
      return {
        points: [
          [cx, a.y + a.h],
          [cx, b.y],
        ],
        label: { x: cx + 6, y: (a.y + a.h + b.y) / 2 + 4, anchor: 'start' },
      };
    }
    const sx = a.x + (l.fromPort?.x ?? a.w);
    const sy = src[i]?.y ?? a.y + a.h / 2;
    if (l.to === null || !chains.has(i)) {
      const len = Math.max(FLOW.stub, l.labelW + 6);
      return {
        points: [
          [sx, sy],
          [a.x + a.w + len, sy],
        ],
        label: { x: a.x + a.w + 5, y: sy - 4, anchor: 'start' },
      };
    }
    const b = rects.get(l.to)!;
    const chain = chains.get(i)!;
    const tx = b.x + (l.toPort?.x ?? 0);
    const ty = dst[i]!.y;
    const points: [number, number][] = [[sx, sy]];
    let y = sy;
    const key = `${l.from}/${l.fromPort?.y ?? ''}`;
    for (let k = 0; k < chain.length - 1; k++) {
      const to = k === chain.length - 2 ? ty : chain[k + 1]!.y + FLOW.lane / 2;
      if (Math.abs(to - y) > 0.5) {
        const cx = channelX(chain[k]!.rank, key);
        points.push([cx, y], [cx, to]);
      }
      y = to;
    }
    points.push([tx, y]);
    return {
      points,
      label: atSource(l)
        ? { x: sx + 5, y: sy - 4, anchor: 'start' }
        : { x: tx - 5, y: ty - 4, anchor: 'end' },
    };
  });
  return {
    width: Math.ceil(width),
    height: Math.ceil(height),
    nodes: rects,
    above,
    below,
    routes,
    mode,
  };
}

/** The zoom a drawing of this size gets in the pane. */
export const paneZoom = (s: { width: number; height: number }, pane: FlowSize): number =>
  Math.min(1, pane.w / s.width, pane.h / s.height);

/**
 * The layout for a pane: the least folded mode that reaches `FLOW.goodZoom`, else the one with the largest zoom
 * (a more folded one must be clearly larger, 8%, to win). Deterministic.
 */
export function layoutFlow(nodes: FlowNode[], links: FlowLink[], pane: FlowSize): FlowLayout {
  let best: FlowLayout | null = null;
  for (const mode of ['spread', 'mid', 'tight', 'chain'] as const) {
    const l = layoutMode(nodes, links, mode);
    const z = paneZoom(l, pane);
    if (z >= FLOW.goodZoom) return best && paneZoom(best, pane) >= z ? best : l;
    if (!best || z > paneZoom(best, pane) * 1.08) best = l;
  }
  return best!;
}

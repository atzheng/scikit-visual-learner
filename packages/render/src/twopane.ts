// Two-pane renderer (svl-61q.2, CONTRACTS.md section 8 "Two-pane view"): an object SHELF (a grid of cards in
// creation order, no wires) and a STAGE (the current line: its call box, the objects it uses and the wires
// between them). Framework-free. The layout of the stage is a pure function (`planStage`); `mountTwoPane`
// builds the DOM. Each object card is one stable element that moves between its shelf slot and the stage.
import {
  chipBoxes,
  lineEnd,
  lineStageAt,
  reprTruncated,
  shelfAt,
  shelfOrder,
  stageAt,
  stateAt,
  valueNames,
} from '@machines/log';
import type {
  CallNode,
  EventLog,
  GEdge,
  GNode,
  GraphModel,
  InstanceNode,
  LineStageModel,
  ShelfEntry,
  ValueCard,
  StageModel,
  StageParticipant,
  StepState,
  Token,
} from '@machines/log';
import type { ELK } from 'elkjs/lib/elk-api';
import { FLOW, layoutFlow } from './flow';
import type { FlowLink, FlowNode } from './flow';
import { layout, typeText } from './layout';
import type { Laid, LaidNode, Measure } from './layout';
import { nodePackages, tagChip } from './modules';
import { mount } from './mount';
import type { DiagramController, MountOptions } from './mount';
import {
  attrRowsFor,
  DOCS_HINT,
  methodDocTarget,
  moreMethodsFor,
  nodeDocTarget,
  SVG_NS,
  wireTypeLabel,
  roundedPath,
} from './svg';
import type { MethodDocTarget } from './svg';

/** Room around a card's box inside its element: the "x3" badge above, a status message below. */
export const CARD_PAD = { l: 6, t: 22, r: 6, b: 30 };
/** Height of a shelf placeholder (px): one line, so its text is never cut. */
export const PH_MAX_H = 30;
/** Width of the narrowest placeholder (px): a one-letter name still reads as an outline. */
const PH_MIN_W = 56;
/** Margins of the row of cards of a step without a call box. */
export const STAGE = { margin: 16, colGap: 24 };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  w: number;
  h: number;
}
/** A box's size and where its ports sit (x from the box's left edge). */
export interface BoxSize extends Size {
  /** Port positions on the box (unused since svl-waq: wires meet the box's sides). */
  ports?: Record<string, number>;
  /**
   * svl-u3v: the box is the callee's own card (a function, a class or the module of the call): the stage draws it
   * where the call box would stand, wires the call's ports to its edges, and labels it with `label`.
   */
  callee?: true;
  label?: string;
}

export interface PlanItem {
  /** Card key: `node`, or `node#object` for one object of a merged loop box, or `chip:<edge>`. */
  key: string;
  participant: StageParticipant;
  /** The box of the card (without the padding around it). */
  rect: Rect;
  /** Line groups (svl-qol): the index of the call whose participant this card shows. */
  call?: number;
}
export interface PlanWire {
  /** The graph edge; null for the owner line. */
  edge: string | null;
  from: string;
  to: string;
  points: [number, number][];
  arrow: boolean;
  label: {
    x: number;
    y: number;
    type: string;
    name: string;
    anchor: 'start' | 'middle' | 'end';
  } | null;
  /** Line groups: the call the wire belongs to. */
  call?: number;
  /** svl-waq: the wire stops short of `to`, which is drawn to the left of the call. */
  stub?: true;
}
export interface StagePlan {
  width: number;
  height: number;
  box: Rect | null;
  items: PlanItem[];
  wires: PlanWire[];
  /** Inline scalars and literals, one text line each, beside the call box (nested: under the owner). */
  /** The inline values: one argument card each (`cards`: its rows; `lines`: its full text). */
  values: {
    x: number;
    y: number;
    w: number;
    h: number;
    lines: string[];
    cards: string[][];
    call?: number;
  } | null;
  /**
   * svl-a9e: true when the call is a method drawn inside its owner's card; `box` is then the method's box
   * inside that card (canvas coordinates) and there is no separate call box.
   */
  nested?: true;
  /** svl-u3v: the call box is the callee's own card (an item with role `callee`), not a card of its own. */
  calleeBox?: true;
  /** Text drawn beside a callee card: the call's name (`read_csv` on the `pd` card). Canvas coordinates. */
  callLabels?: { x: number; y: number; text: string; call?: number }[];
  /** Nested layouts: the method boxes, one per call, in call order. */
  boxes?: Rect[];
  /** Line groups (svl-qol, `planLine`): every call drawn, in call order; `box` is the current one's. */
  calls?: PlanCall[];
  /** Line groups: the inline values of every call's layout (`values` is the last). */
  valuesAll?: NonNullable<StagePlan['values']>[];
}

/**
 * svl-17v: the part of a line group's stage to keep in view: the current call's box and the cards that belong to it
 * (null for a single call: its stage is shown from the top). Canvas coordinates.
 */
export function currentFocus(plan: StagePlan | null): Rect | null {
  const cur = plan?.calls?.find((c) => c.current);
  if (!plan || !cur) return null;
  const rs: Rect[] = [
    cur.rect,
    ...plan.items.filter((i) => i.call === cur.call).map((i) => i.rect),
    ...(plan.valuesAll ?? []).filter((v) => v.call === cur.call),
  ];
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.w));
  const y1 = Math.max(...rs.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Where the current method's box sits inside its owner's card (svl-a9e): relative to the owner's box. */
export interface NestedBox {
  rect: Rect;
}

/** A value card's text, `name = repr`: the card shows it on one line (cut by CSS), the title and the label say it whole. */
export function valueCardText(v: ValueCard, names: string[] = v.names.map((n) => n.name)): string {
  const who = [...new Set(names)].join(', ');
  return v.text === null ? who : `${who} = ${v.text}`;
}
const BREAKS = /[\n\r\t\v\f\u2028\u2029]/;
const ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const escaped = (c: string): string =>
  ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;

/**
 * A literal's source text (or a repr) on one line. Outside strings, line breaks with their indentation become one
 * space and comments go. Inside a string nothing is collapsed: a real newline or tab is drawn as its escape.
 */
export function oneLine(src: string): string {
  if (!BREAKS.test(src)) return src;
  let out = '';
  let quote = ''; // the delimiter of the string we are in
  let raw = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') {
        const next = src[i + 1] ?? '';
        const eol = next === '\r' && src[i + 2] === '\n' ? 2 : next === '\n' ? 1 : 0;
        // a backslash before a line break continues the line: it is no part of the value, unless the string is raw
        if (eol && !raw) i += eol;
        else {
          out += c + (BREAKS.test(next) ? escaped(next) : next);
          i++;
        }
      } else if (src.startsWith(quote, i)) {
        out += quote;
        i += quote.length - 1;
        quote = '';
      } else if (c === '\r' && src[i + 1] === '\n') {
        continue; // Python reads CRLF in source as one newline
      } else out += BREAKS.test(c) ? escaped(c) : c;
    } else if (c === '"' || c === "'") {
      quote = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      raw = /r[bf]?$/i.test(out);
      out += quote;
      i += quote.length - 1;
    } else if (c === '#') {
      while (i + 1 < src.length && !/[\n\r]/.test(src[i + 1]!)) i++;
    } else if (/\s/.test(c) || (c === '\\' && /[\n\r]/.test(src[i + 1] ?? ''))) {
      let j = i;
      while (j < src.length && /[\s\\]/.test(src[j]!)) j++;
      const run = src.slice(i, j);
      if (!BREAKS.test(run)) out += run;
      else if (!/[([{]$/.test(out) && !/^[)\]}]/.test(src.slice(j))) out = `${out.trimEnd()} `;
      else out = out.trimEnd();
      i = j - 1;
    } else out += c;
  }
  return out;
}

const points = (s: string): string[] => Array.from(s);

/** Cuts `s` to `max` code points with "…" in the middle (names, strings). */
function cut(s: string, max: number): string {
  const c = points(s);
  if (c.length <= max) return s;
  const head = Math.ceil((max - 1) / 2);
  return `${c.slice(0, head).join('')}…${c.slice(c.length - (max - 1 - head)).join('')}`;
}

const NUMBER = String.raw`-?(?:0[xXoObB]\w+|(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?j?)`;

/**
 * A number in at most `max` characters that still says its size: fraction digits are cut and the exponent stays
 * (`1.2345…e-05`); digits of the integer part are never dropped silently (`1234567…(25 digits)`). `open`: the
 * recorder had already cut it, so the count is a lower bound. A very small `max` may be exceeded.
 */
function cutNumber(n: string, max: number, open = false): string {
  if (n.length <= max && !open) return n;
  const [, sign = '', int = '', frac = '', exp = ''] =
    /^(-?)([\d_]*)(\.\d*)?((?:[eE][+-]?\d+)?j?)$/.exec(n) ?? [];
  const least = sign.length + int.length; // what must survive for the size to stay readable
  if (exp && least + 1 + exp.length <= max) return `${n.slice(0, max - 1 - exp.length)}…${exp}`;
  if (!exp && frac && least + 2 <= max) return `${n.slice(0, max - 1)}…`;
  const digits = (int || n).replace(/\D/g, '').length;
  const note = `…(${digits}${open ? '+' : ''} digits)${exp}`;
  return `${n.slice(0, Math.max(sign.length + 1, Math.min(least - 1, max - note.length)))}${note}`;
}

/** Where the numbers of a repr or literal are, outside its strings. */
function numberSpans(s: string): [number, number][] {
  const re = new RegExp(
    String.raw`("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(?<![A-Za-z_\d.])${NUMBER}`,
    'g',
  );
  return [...s.matchAll(re)].flatMap((m) =>
    m[1] === undefined ? [[m.index, m.index + m[0].length] as [number, number]] : [],
  );
}

/**
 * A value's text in at most `max` characters. A number keeps its size (`cutNumber`); anything else is cut in
 * the middle, never through a number outside a string.
 */
function cutValue(s: string, max: number): string {
  const whole = new RegExp(`^(${NUMBER})(…|\\.\\.\\.)?$`).exec(s);
  if (whole) return cutNumber(whole[1]!, max, whole[2] !== undefined);
  const c = points(s);
  if (c.length <= max) return s;
  const h = Math.ceil((max - 1) / 2);
  let head = c.slice(0, h).join('').length;
  let tail = s.length - c.slice(c.length - (max - 1 - h)).join('').length;
  const spans = numberSpans(s);
  for (const [a, b] of spans) {
    if (a < head && head < b) head = a;
    if (a < tail && tail < b) tail = b;
  }
  const out = `${s.slice(0, head)}…${s.slice(tail)}`;
  // nothing but brackets left: show the first number, shortened honestly, instead
  const [first] = spans;
  if (first && !/[\p{L}\p{N}]/u.test(out)) {
    const [a, b] = first;
    const more = b < s.length - 1 ? '…' : '';
    return `${s.slice(0, a)}${cutNumber(s.slice(a, b), max - a - 2)}${more}${s.slice(-1)}`;
  }
  return out;
}
/** A value card always keeps at least this much of its value, however long its names are. */
const VALUE_MIN_CHARS = 10;

/** What a value card draws (svl-c10): `valueCardText` with long names, then the value, cut to the card's width. */
export function valueCardShown(v: ValueCard, names?: string[]): string {
  const text = valueCardText(v, names);
  if (v.text === null || text.length <= VALUE_CARD_MAX_CHARS)
    return cut(text, VALUE_CARD_MAX_CHARS);
  const who = text.slice(0, text.length - v.text.length - 3);
  const room = VALUE_CARD_MAX_CHARS - 3;
  const name = cut(who, Math.max(room - v.text.length, room - VALUE_MIN_CHARS));
  return `${name} = ${cutValue(v.text, room - name.length)}`;
}
/** The size of a value card's box (svl-o6m): one line of its text, at most `VALUE_CARD_MAX_CHARS` characters wide. */
export const VALUE_CARD_MAX_CHARS = 26;
export function valueCardSize(v: ValueCard): Size {
  const chars = Math.min(VALUE_CARD_MAX_CHARS, Math.max(4, valueCardText(v).length));
  return { w: Math.ceil(chars * 7.4) + 28, h: 30 };
}

/** The key of a participant's card. */
export function cardKey(p: StageParticipant, merged: boolean): string {
  if (p.kind === 'chip') return `chip:${p.edge ?? p.node}`;
  return merged && p.object !== null ? `${p.node}#${p.object}` : p.node;
}

/** An argument card's row holds this many characters; the cards sit beside the call box unless that is wider than the other. */
export const ARG_MAX_CHARS = 24;
const ARG = { char: 7.3, padX: 20, row: 16, padY: 6, gap: 4 };

const rowWidth = (sizes: Size[]): number =>
  sizes.reduce((a, s) => a + s.w, 0) + Math.max(0, sizes.length - 1) * STAGE.colGap;

/**
 * `in  test_size = 0.2`, `out score = 0.93 : float`: the word, not a colour, says which way it goes. A value the
 * recorder kept none of says so; nothing else (no source expression) stands in for it.
 */
export function valueLine(v: StageModel['values'][number]): string {
  const head = `${v.role === 'input' ? 'in ' : 'out'}  ${v.param}`;
  const type = v.type ? ` : ${v.type}` : '';
  return v.text === null
    ? `${head}${type} (value not recorded)`
    : `${head} = ${oneLine(v.text)}${type}`;
}

/**
 * The rows of an inline value's card (svl-c10): one row when the whole value fits (the type is left out before
 * anything is cut), else the parameter on the first row and the value under it. The full line is the tooltip.
 */
export function argRows(v: StageModel['values'][number]): string[] {
  const dir = v.role === 'input' ? 'in ' : 'out';
  const head = `${dir} ${v.param}`;
  const type = v.type ? ` : ${v.type}` : '';
  const text = v.text === null ? null : oneLine(v.text);
  if (text !== null)
    for (const t of [type, ''])
      if (`${head} = ${text}${t}`.length <= ARG_MAX_CHARS) return [`${head} = ${text}${t}`];
  const room = ARG_MAX_CHARS - 2;
  const first = `${dir} ${cut(v.param, ARG_MAX_CHARS - dir.length - 3)}${text === null ? '' : ' ='}`;
  if (text === null) return [first, `  ${cut(`not recorded${type}`, room)}`];
  const value = text.length + type.length <= room ? `${text}${type}` : cutValue(text, room);
  return [first, `  ${value}`];
}

const argHeight = (rows: string[]): number => rows.length * ARG.row + ARG.padY;

/** The column of argument cards for a call's inline values (at 0, 0). */
function argBlock(values: StageModel['values']): NonNullable<StagePlan['values']> {
  const cards = values.map(argRows);
  const chars = Math.max(...cards.flat().map((r) => r.length));
  return {
    x: 0,
    y: 0,
    w: Math.ceil(chars * ARG.char) + ARG.padX,
    h: cards.reduce((a, c) => a + argHeight(c), 0) + (cards.length - 1) * ARG.gap,
    lines: values.map(valueLine),
    cards,
  };
}

/** About the room the stage has at 1440 x 900 (px), for a host that does not say (`StageOptions.pane`). */
const STAGE_PANE = { w: 560, h: 700 };

export interface StageOptions {
  /** The room the stage has at zoom 1 (px): the layout folds to fit it. */
  pane?: Size | null;
  /** What to call a card on a wire that cannot reach it (an object the call changed, drawn to its left). */
  nameOf?: (p: StageParticipant) => string;
}

/** One call to lay out. `box`: its own box; `nested`: a method box inside its owner's card. */
interface FlowCall {
  stage: StageModel;
  box: BoxSize | null;
  nested: NestedBox | null;
  tag: string;
  index: number;
}

/** Widths of wire text (px per character of the 11px and 10px mono fonts) and the space between its two parts. */
const labelWidth = (type: string, name: string): number =>
  Math.ceil(type.length * 6.7 + name.length * 6.1 + (type && name ? 4 : 0));

const ownerOf = (st: StageModel): StageParticipant | undefined =>
  st.participants.find((p) => p.kind === 'instance' && p.role === 'owner');

/**
 * The calls of a stage as one layered graph, left to right (svl-waq): the objects a call uses on its left, the
 * objects it makes on its right, a call's output feeding the next call's box. One card per object. A method call
 * is a box inside its owner's card, which is then one node, unless one of its inputs is made from the owner by
 * an earlier call: then the method gets a box of its own, with the owner line. A wire that would have to run
 * back to a card (a call changes an object that the line already used) is a short stub out of the call instead.
 */
function planCalls(
  calls: FlowCall[],
  size: (p: StageParticipant) => Size,
  mergedOf: (p: StageParticipant) => boolean,
  log: EventLog | undefined,
  opts: StageOptions,
): StagePlan {
  const cardOf = (p: StageParticipant): string => cardKey(p, mergedOf(p));
  const nodes = new Map<string, FlowNode>();
  /** Card key -> the node that draws it (a callee card that is a call box is that call's node). */
  const nodeOf = new Map<string, string>();
  const cards = new Map<string, { p: StageParticipant; call: number }>();
  const next = new Map<string, string[]>();
  const reaches = (a: string, b: string): boolean => {
    const seen = new Set<string>();
    const todo = [a];
    while (todo.length) {
      const n = todo.pop()!;
      if (n === b) return true;
      if (!seen.has(n)) {
        seen.add(n);
        todo.push(...(next.get(n) ?? []));
      }
    }
    return false;
  };
  const card = (p: StageParticipant, call: number): string => {
    const key = cardOf(p);
    let id = nodeOf.get(key);
    if (id === undefined) {
      id = key;
      const s = size(p);
      nodes.set(id, { id, w: s.w, h: s.h });
      nodeOf.set(key, id);
      cards.set(key, { p, call });
    }
    return id;
  };
  const links: FlowLink[] = [];
  const wires: Omit<PlanWire, 'points' | 'label'>[] = [];
  const texts: ({ type: string; name: string } | null)[] = [];
  const add = (
    link: Omit<FlowLink, 'labelW'>,
    wire: (typeof wires)[number],
    type: string,
    name: string,
  ) => {
    links.push({ ...link, labelW: labelWidth(type, name) });
    wires.push(wire);
    texts.push({ type, name });
    if (link.to !== null)
      (next.get(link.from) ?? next.set(link.from, []).get(link.from)!).push(link.to);
  };
  const typeOf = (p: StageParticipant): string =>
    // an object is a card that shows its own type; only scalars get a type on the wire
    typeText(p.kind !== 'chip' && p.token ? wireTypeLabel(p.token, log?.values) : '');
  const nameOn = (p: StageParticipant): string => (p.kind === 'chip' ? '' : (p.param ?? ''));

  /** Per call: the node its box is in, and the method box inside it. */
  const places: { node: string; inner: Rect | null }[] = [];
  const valueBlocks: { id: string; block: NonNullable<StagePlan['values']>; call: number }[] = [];
  for (const c of calls) {
    const { stage, tag, index } = c;
    const own = c.nested ? ownerOf(stage) : undefined;
    const ins = stage.participants.filter((p) => p.role === 'input');
    const inner =
      own !== undefined &&
      !ins.some((p) => {
        const from = nodeOf.get(cardOf(p));
        const host = nodeOf.get(cardOf(own)) ?? cardOf(own);
        return cardOf(p) === cardOf(own) || (from !== undefined && reaches(host, from));
      });
    let box: string;
    let rect: Rect | null = null;
    let calleeP: StageParticipant | undefined;
    if (inner) {
      box = card(own, index);
      rect = c.nested!.rect;
    } else {
      box = tag;
      // a method that leaves its owner's card needs a box of its own: without a laid one, its size in the card
      const bs = c.box ?? { w: c.nested!.rect.w, h: c.nested!.rect.h };
      calleeP = bs.callee ? stage.participants.find((p) => p.role === 'callee') : undefined;
      const label =
        calleeP && bs.label ? { w: Math.ceil(bs.label.length * 7.2) + 16, h: 18 } : null;
      nodes.set(box, { id: box, w: bs.w, h: bs.h, below: label, noStack: label !== null });
      if (calleeP) {
        const key = cardOf(calleeP);
        if (!nodeOf.has(key)) {
          nodeOf.set(key, box);
          cards.set(key, { p: calleeP, call: index });
        }
      }
    }
    places.push({ node: box, inner: rect });
    const lane = rect ? { y: rect.y, h: rect.h } : null;
    const inPort = lane ? { toPort: { x: rect!.x, ...lane } } : {};
    const outPort = lane ? { fromPort: { x: rect!.x + rect!.w, ...lane } } : {};
    // the owner of a method that has its own box, or a callee block whose card is elsewhere
    const lead = inner
      ? undefined
      : (stage.participants.find(
          (p) => p.role === 'owner' || (p.role === 'callee' && p !== calleeP),
        ) ?? (calleeP && nodeOf.get(cardOf(calleeP)) !== box ? calleeP : undefined));
    if (lead) {
      const from = card(lead, index);
      if (!reaches(box, from))
        add(
          { from, to: box },
          { edge: null, from: cardOf(lead), to: tag, arrow: false, call: index },
          '',
          lead.role === 'callee' ? 'calls' : 'owner',
        );
    }
    for (const p of ins) {
      const from = card(p, index);
      add(
        { from, to: box, input: !inner, ...inPort },
        { edge: p.edge, from: cardOf(p), to: tag, arrow: true, call: index },
        typeOf(p),
        nameOn(p),
      );
    }
    for (const p of stage.participants) {
      if (p.role !== 'output' && p.role !== 'created') continue;
      const known = nodeOf.get(cardOf(p));
      const back = known !== undefined && reaches(known, box);
      const wire = { edge: p.edge, from: tag, to: cardOf(p), arrow: true, call: index };
      if (back)
        add(
          { from: box, to: null, ...outPort },
          { ...wire, stub: true },
          '',
          `${p.changed ? 'changes ' : 'to '}${opts.nameOf?.(p) ?? p.param ?? ''}`.trim(),
        );
      else {
        const to = card(p, index);
        add({ from: box, to, product: !inner, ...outPort }, wire, typeOf(p), nameOn(p));
      }
    }
    if (stage.values.length)
      valueBlocks.push({ id: box, block: argBlock(stage.values), call: index });
  }
  // the inline values of a call stand over its box (several methods of one card: one column of them)
  const blocksOf = new Map<string, typeof valueBlocks>();
  for (const v of valueBlocks) (blocksOf.get(v.id) ?? blocksOf.set(v.id, []).get(v.id)!).push(v);
  for (const [id, bs] of blocksOf)
    nodes.get(id)!.above = {
      w: Math.max(...bs.map((b) => b.block.w)),
      h: bs.reduce((a, b) => a + b.block.h, 0) + (bs.length - 1) * ARG.gap,
    };

  const flow = layoutFlow([...nodes.values()], links, opts.pane ?? STAGE_PANE);

  const items: PlanItem[] = [];
  for (const [key, { p, call }] of cards) {
    const r = flow.nodes.get(nodeOf.get(key)!)!;
    items.push({ key, participant: p, rect: { ...r }, call });
  }
  const planWires: PlanWire[] = wires.map((w, i) => {
    const route = flow.routes[i]!;
    const t = texts[i]!;
    return {
      ...w,
      points: route.points,
      label: { x: route.label.x, y: route.label.y, anchor: route.label.anchor, ...t },
    };
  });
  const values: NonNullable<StagePlan['values']>[] = [];
  for (const [id, bs] of blocksOf) {
    const at = flow.above.get(id)!;
    // the column grows away from its box, so the first calls of a line have theirs next to it
    const up = at.y < flow.nodes.get(id)!.y;
    let y = up ? at.y + at.h : at.y;
    for (const b of bs) {
      if (up) y -= b.block.h;
      values.push({ ...b.block, x: at.x + (at.w - b.block.w) / 2, y, call: b.call });
      y += up ? -ARG.gap : b.block.h + ARG.gap;
    }
  }
  values.sort((a, b) => a.call! - b.call!);
  const boxes = places.map(({ node, inner }) => {
    const r = flow.nodes.get(node)!;
    return inner ? { x: r.x + inner.x, y: r.y + inner.y, w: inner.w, h: inner.h } : { ...r };
  });
  const calleeBoxAt = calls.map((c) => c.box?.callee === true);
  const callLabels = calls.flatMap((c, i) => {
    const at = flow.below.get(places[i]!.node);
    return at && places[i]!.inner === null && c.box?.label
      ? [{ x: at.x + 8, y: at.y + at.h / 2 + 1, text: c.box.label, call: c.index }]
      : [];
  });
  return {
    width: flow.width,
    height: flow.height,
    box: boxes[boxes.length - 1]!,
    items,
    wires: planWires,
    values: values[values.length - 1] ?? null,
    valuesAll: values,
    callLabels,
    boxes,
    calls: calls.map((c, i) => ({
      call: c.index,
      node: c.stage.node,
      rect: boxes[i]!,
      nested: places[i]!.inner !== null,
      current: i === calls.length - 1,
      ...(places[i]!.inner === null && calleeBoxAt[i] ? { calleeBox: true as const } : {}),
    })),
  };
}

/**
 * The stage of one call (see `planCalls`). Without a box (an import, an instance made by an expression) the
 * objects stand in one row and there are no wires. Deterministic.
 */
export function planStage(
  stage: StageModel,
  size: (p: StageParticipant) => Size,
  box: BoxSize | null,
  mergedOf: (p: StageParticipant) => boolean,
  log?: EventLog,
  nested?: NestedBox | null,
  opts: StageOptions = {},
): StagePlan {
  const inner = nested && ownerOf(stage) ? nested : null;
  if (!box && !inner) {
    const items: PlanItem[] = [];
    const row = stage.participants.map((p) => ({ p, s: size(p) }));
    const rh = Math.max(0, ...row.map((r) => r.s.h));
    let x = STAGE.margin;
    for (const { p, s } of row) {
      items.push({
        key: cardKey(p, mergedOf(p)),
        participant: p,
        rect: { x, y: STAGE.margin + (rh - s.h) / 2, w: s.w, h: s.h },
      });
      x += s.w + STAGE.colGap;
    }
    return {
      width: STAGE.margin * 2 + rowWidth(row.map((r) => r.s)),
      height: STAGE.margin * 2 + rh,
      box: null,
      items,
      wires: [],
      values: null,
    };
  }
  const plan = planCalls(
    [{ stage, box, nested: inner, tag: 'box', index: 0 }],
    size,
    mergedOf,
    log,
    opts,
  );
  // one call: no line group, and nothing says which call a card belongs to
  const [call] = plan.calls!;
  delete plan.calls;
  delete plan.valuesAll;
  for (const it of plan.items) delete it.call;
  for (const w of plan.wires) delete w.call;
  if (call!.nested) plan.nested = true;
  else delete plan.boxes;
  if (call!.calleeBox) plan.calleeBox = true;
  return plan;
}

/** One call of a line group on the stage (svl-qol). */
export interface PlanCall {
  /** Index into the group's calls. */
  call: number;
  node: string;
  /** The call's box: its own card, or for a method the box inside its owner's card. */
  rect: Rect;
  nested: boolean;
  current: boolean;
  /** svl-u3v: the box is the callee's card (an item of the plan), so no card is made for `node`. */
  calleeBox?: true;
}

/**
 * The stage of a line group (svl-qol): every call of the line that has run so far, as one left-to-right graph
 * (`planCalls`). A wire exists only for an edge a call's own stage reported. Null when a call has no box to draw:
 * the caller then draws the current call alone.
 */
export function planLine(
  line: LineStageModel,
  size: (p: StageParticipant) => Size,
  boxOf: (stage: StageModel, calleeOk?: boolean) => BoxSize | null,
  nestedOf: (stage: StageModel) => NestedBox | null,
  mergedOf: (p: StageParticipant) => boolean,
  log?: EventLog,
  opts: StageOptions = {},
): StagePlan | null {
  const calleesUsed = new Set<string>();
  const calls: FlowCall[] = [];
  for (const [k, c] of line.calls.entries()) {
    const nested = ownerOf(c.stage) ? nestedOf(c.stage) : null;
    // a callee card can be the call box once in a line (a second call of the same block gets a plain box)
    const cp = c.stage.participants.find((p) => p.role === 'callee');
    const ok = cp === undefined || !calleesUsed.has(cp.node);
    if (cp && ok) calleesUsed.add(cp.node);
    // (a nested method that has to leave its owner's card needs the plain box too)
    const box = boxOf(c.stage, ok);
    if (!box && !nested) return null;
    calls.push({ stage: c.stage, box, nested, tag: `box#${k}`, index: k });
  }
  const p = planCalls(calls, size, mergedOf, log, opts);
  if (p.calls!.some((c) => c.calleeBox)) p.calleeBox = true;
  if (p.calls![p.calls!.length - 1]!.nested) p.nested = true;
  return p;
}

/**
 * The first `n` calls of a planned line (svl-waq): what has run, where it stands in the plan of the whole line,
 * so no card moves as the line runs. A call's nesting and stubs depend only on earlier calls, so these are the
 * cards and wires that planning the `n` calls alone would give. The canvas is the whole line's where that still
 * reads at `FLOW.goodZoom` in the `pane`; else it is cut back to that size, or to what is shown if that is more,
 * so the first steps of a long line are not drawn tiny (the zoom then changes as the line grows; positions do not).
 */
export function planPart(
  plan: StagePlan,
  line: LineStageModel,
  n: number,
  mergedOf: (p: StageParticipant) => boolean,
  pane: Size = STAGE_PANE,
): StagePlan {
  if (!plan.calls || n >= plan.calls.length) return plan;
  const shown = new Set(
    line.calls.slice(0, n).flatMap((c) => c.stage.participants.map((p) => cardKey(p, mergedOf(p)))),
  );
  const calls = plan.calls
    .filter((c) => c.call < n)
    .map((c) => ({ ...c, current: c.call === n - 1 }));
  const cur = calls[calls.length - 1]!;
  const values = (plan.valuesAll ?? []).filter((v) => v.call! < n);
  const items = plan.items.filter((i) => shown.has(i.key));
  const wires = plan.wires.filter((w) => w.call! < n);
  const callLabels = (plan.callLabels ?? []).filter((l) => l.call! < n);
  // how far what is shown reaches
  const rects = [...items.map((i) => i.rect), ...calls.map((c) => c.rect), ...values];
  const xs = [
    ...rects.map((r) => r.x + r.w),
    ...wires.flatMap((w) => w.points.map(([x]) => x)),
    ...wires.map((w) =>
      w.label && w.label.anchor === 'start'
        ? w.label.x + labelWidth(w.label.type, w.label.name)
        : 0,
    ),
    ...callLabels.map((l) => l.x + l.text.length * 7.2 + 16),
  ];
  const ys = [
    ...rects.map((r) => r.y + r.h),
    ...wires.flatMap((w) => w.points.map(([, y]) => y)),
    ...callLabels.map((l) => l.y + 8),
  ];
  const cut = (full: number, used: number[], room: number): number =>
    Math.min(
      full,
      Math.max(Math.ceil(Math.max(...used)) + FLOW.margin, Math.floor(room / FLOW.goodZoom)),
    );
  const part: StagePlan = {
    width: cut(plan.width, xs, pane.w),
    height: cut(plan.height, ys, pane.h),
    box: cur.rect,
    items,
    wires,
    values: values[values.length - 1] ?? null,
    valuesAll: values,
    callLabels,
    boxes: plan.boxes!.slice(0, n),
    calls,
  };
  if (calls.some((c) => c.calleeBox)) part.calleeBox = true;
  if (cur.nested) part.nested = true;
  return part;
}

// ---------------------------------------------------------------------------------------------
// DOM

export interface TwoPaneOptions {
  onSelectNode?(id: string): void;
  onOpenDocs?(target: MethodDocTarget, nodeId: string): void;
  /**
   * The room the stage has at zoom 1 (px), asked at every step (svl-waq); `shelfW` is the width of the widest
   * shelf card (the shelf is never narrower). Default: about a 1440 x 900 window's.
   */
  pane?(shelfW: number): Size | null;
  /** Text width in px (tests pass a fixed one). */
  measure?: Measure;
  elk?: ELK;
  /** svl-44t: the folded temporaries (`GEdge.chip.node`) shown as cards from the start. */
  open?: ReadonlySet<string>;
  /**
   * The student pressed a temporary's control: the host answers with `setOpen`. `key` is the card's key.
   * Without it the view opens and folds the card itself.
   */
  onToggleChip?(node: string, key: string): void;
}

export interface CardInfo {
  /** The element's `data-card`: `node`, or `node#object` for one object of a merged loop box. */
  key: string;
  node: string;
  object: string | null;
  /** `shelf`: in its slot; `stage`: at its stage position; `hidden`: not shown at this step. */
  where: 'shelf' | 'stage' | 'hidden';
  /** The card's rectangle in its shelf slot, relative to the host element (null while its slot is hidden). */
  shelf: Rect | null;
  /** The card's rectangle on the stage, relative to the host element (null while it is not on the stage). */
  stage: Rect | null;
}

export interface SetStepOptions {
  /**
   * Animate the cards from where they were to where they are now (FLIP, ~250ms, ease-out, transforms only).
   * Default false: snap. The caller decides: a single step (arrow keys, buttons) animates; slider drags,
   * jumps, event-list clicks and re-runs snap. `prefers-reduced-motion: reduce` always snaps.
   */
  animate?: boolean;
  /**
   * Called once the new step's cards are placed and before the animation measures where they land. The host
   * sets the stage zoom here, so the cards fly to their final, already zoomed places and nothing is re-fitted
   * mid-flight. Called for snapping steps too.
   */
  fit?: () => void;
}

/**
 * svl-44t: the room a temporary's card takes around its box: the sides and bottom of its dashed frame, and on
 * top its control with the box's module tag under it.
 */
export const OPEN_CHIP = { pad: 8, head: 34, minW: 124 };

/** How far outside the focus ring the cursor's ring is drawn (px). */
const CURSOR_GAP = 4.5;

/** Animation length in ms. */
export const MOVE_MS = 325;
/** z-index of a card in flight: above the stage, the shelf, other cards and the wires. */
export const FLY_Z = 1000;
/** Length of the wire and value fades that frame the two phases, in ms. */
const FADE_MS = 150;

export interface CardMove {
  key: string;
  /**
   * `move`: the card was visible and still is (shelf to stage and back); `enter`: it was not visible before;
   * `leave` (stepping back only): it was an output of the step being left and is not visible after it.
   */
  kind: 'move' | 'enter' | 'leave';
  /** Where the card was, relative to where it is now (the start of the transform). Zero for `enter`. */
  dx: number;
  dy: number;
  /**
   * Which phase of the step animation plays it (svl-aut). 1: cards that go back to the shelf and cards that stay
   * on the stage and take their new places. 2: cards that come onto the stage, from the shelf or from nowhere.
   * Stepping back needs no special case: what the later step used leaves in phase 1, what the earlier step used
   * returns in phase 2.
   * Phase 3 (svl-8rx, forward): the step's outputs and created objects, which come onto the stage after the inputs
   * have landed. Phase 0 (stepping back): the outputs of the step being left go first, before phase 1.
   */
  phase: 0 | 1 | 2 | 3;
}

export interface PlanMovesOptions {
  /** Each card's rectangle relative to the shelf (null for a card not in it), before and after. */
  before: ReadonlyMap<string, Rect | null>;
  after: ReadonlyMap<string, Rect | null>;
}

/**
 * Pure FLIP plan: from each card's rectangle before a step change and after it (null = not visible), which
 * cards move and from where. One function serves both directions: stepping back swaps before and after, so a
 * card that went shelf -> stage now goes stage -> shelf. Cards that disappear are not animated. `rel` holds
 * the rectangles relative to the shelf (null for a card not in it): a card whose place in the shelf did not
 * change is not animated, so a resizing stage does not slide the whole shelf.
 */
export function planMoves(
  before: ReadonlyMap<string, Rect | null>,
  after: ReadonlyMap<string, Rect | null>,
  rel?: PlanMovesOptions,
  /**
   * svl-8rx: the keys of the cards that are outputs or created objects of the later of the two steps, and the
   * direction. Forward, the ones that come onto the stage are phase 3 (after the inputs); in reverse, the ones
   * that leave it (to the shelf, or out of sight: kind `leave`) are phase 0 (before everything else).
   */
  outputs?: { keys: ReadonlySet<string>; reverse: boolean },
): CardMove[] {
  const out: CardMove[] = [];
  const outs = outputs?.keys;
  const rev = outputs?.reverse === true;
  if (rev && outs && rel)
    for (const [key, b] of before)
      if (b && outs.has(key) && !rel.before.get(key) && !after.get(key))
        out.push({ key, kind: 'leave', dx: 0, dy: 0, phase: 0 });
  for (const [key, a] of after) {
    if (!a) continue;
    const b = before.get(key);
    // a shelf card that kept its place within the shelf stays put, even if the shelf itself shifted
    const rb = rel?.before.get(key);
    const ra = rel?.after.get(key);
    if (b && rb && ra && Math.abs(rb.x - ra.x) < 1 && Math.abs(rb.y - ra.y) < 1) continue;
    // phase 2 only for a card that ends on the stage (not in the shelf) and was not on the stage before; without
    // `rel` a move is phase 1
    const toStage = !!rel && !ra;
    const fromStage = !!rel && !!b && !rb;
    const lateOut = !!outs && !rev && outs.has(key);
    const earlyOut = !!outs && rev && outs.has(key);
    if (!b) out.push({ key, kind: 'enter', dx: 0, dy: 0, phase: lateOut ? 3 : 2 });
    else if (
      Math.abs(b.x - a.x) >= 1 ||
      Math.abs(b.y - a.y) >= 1 ||
      Math.abs(b.w - a.w) >= 1 ||
      Math.abs(b.h - a.h) >= 1
    )
      out.push({
        key,
        kind: 'move',
        dx: b.x - a.x,
        dy: b.y - a.y,
        phase:
          toStage && !fromStage ? (lateOut ? 3 : 2) : earlyOut && fromStage && !toStage ? 0 : 1,
      });
  }
  return out;
}

/** Time the output wire takes to draw in the creation flourish, in ms (it starts a little before phase 3 ends). */
const DRAW_MS = 280;
/** How long the accent ring around a new card expands and fades, in ms. */
const RING_MS = 450;
/** How long the producing call box's press takes, in ms. */
const PRESS_MS = 220;

/**
 * svl-2db: which cards get the creation flourish (pop, ring, wire draw). Only cards that were not visible before
 * the step and arrive in phase 3 of a forward step: objects the step made. An output that was already on the shelf
 * (kind `move`) flies in plain, and stepping back has no flourish at all.
 */
export function planCreations(moves: readonly CardMove[], reverse: boolean): Set<string> {
  const keys = new Set<string>();
  if (reverse) return keys;
  for (const m of moves) if (m.kind === 'enter' && m.phase === 3) keys.add(m.key);
  return keys;
}

/** svl-jhe: a wire's identity across steps: its two cards and its graph edge (the owner line has none). */
export function wireId(w: Pick<PlanWire, 'from' | 'to' | 'edge'>, scope = ''): string {
  // a line's first call is `box` while it is alone on the stage and `box#0` once the group has more
  const k = (key: string): string => (key === 'box' ? 'box#0' : key);
  // the owner line has no edge: only the same line group (`scope`) can keep it
  return `${k(w.from)}>${k(w.to)}|${w.edge ?? `@${scope}`}`;
}

/**
 * svl-jhe: which wires of the step being left persist into the next one. `kept` wires stay drawn and steady,
 * `added` ones animate in, `removed` ones fade out. Order follows `next` (kept, added) and `prev` (removed).
 */
export function diffWires(
  prev: readonly PlanWire[],
  next: readonly PlanWire[],
  prevScope = '',
  nextScope = prevScope,
): { kept: PlanWire[]; added: PlanWire[]; removed: PlanWire[] } {
  const before = new Set(prev.map((w) => wireId(w, prevScope)));
  const after = new Set(next.map((w) => wireId(w, nextScope)));
  return {
    kept: next.filter((w) => before.has(wireId(w, nextScope))),
    added: next.filter((w) => !before.has(wireId(w, nextScope))),
    removed: prev.filter((w) => !after.has(wireId(w, prevScope))),
  };
}

export interface TwoPaneController {
  /** Show step `step` (clamped; NaN is 0). Snaps unless `opts.animate`. A running animation is finished first. */
  setStep(step: number, opts?: SetStepOptions): void;
  readonly step: number;
  /**
   * svl-44t: which temporaries are shown as cards (the others are chips). The same step is drawn again: the
   * model, the steps and the shelf do not change.
   */
  setOpen(open: ReadonlySet<string>, opts?: SetStepOptions): void;
  /** Finish a running animation at once: the host calls this before it changes the stage zoom (svl-qad). */
  finish(): void;
  /**
   * Mark the box of a graph node (the call under the editor cursor) with `md-cursor` and a ring of its own (the focus ring
   * stays free); null clears. Its box on
   * the stage, else in a shelf card; nothing when neither is drawn. Kept across steps. Never scrolls or focuses.
   */
  hover(node: string | null): void;
  /** Every card that exists so far, with where it is and its two rectangles. */
  cards(): CardInfo[];
  /** The stable element of a card, by key. */
  card(key: string): HTMLElement | null;
  /** The stage layout of the current step (canvas coordinates), null when nothing is on the stage. */
  readonly plan: StagePlan | null;
  readonly shelfEl: HTMLElement;
  readonly stageEl: HTMLElement;
  destroy(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const sv = <K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number> = {},
  cls?: string,
  text?: string,
): SVGElementTagNameMap[K] => {
  const e = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (cls) e.setAttribute('class', cls);
  if (text !== undefined) e.textContent = text;
  return e;
};

interface Card {
  key: string;
  node: string;
  object: string | null;
  wrap: HTMLElement;
  ctl: DiagramController | null;
  size: Size;
}

/** Columns for an instance's method boxes: one while they are few, more so a card with many methods stays short. */
export function methodColumns(n: number): number {
  return n <= 4 ? 1 : Math.ceil(n / 4);
}
function pick<V>(rec: Record<string, V>, ids: ReadonlySet<string>): Record<string, V> {
  return Object.fromEntries(Object.entries(rec).filter(([k]) => ids.has(k)));
}

const STAGEABLE = new Set<GNode['kind']>(['instance', 'import', 'def', 'call', 'expr', 'store']);
let uid = 0;

/** An expression or a store on the stage is cut to this many characters (the step's sentence says it whole). */
export const STAGE_EXPR_MAX = 28;
function stageNode(n: GNode): GNode {
  if (n.kind === 'call') return { ...n, inPorts: [], outPorts: [] };
  if (n.kind === 'expr' || n.kind === 'store')
    return { ...n, text: cut(oneLine(n.text), STAGE_EXPR_MAX) };
  return n;
}

/** An instance card on the stage and the shelf shows at most this many attribute rows (the last may be "… N more"). */
export const MAX_CARD_ROWS = 6;
/**
 * svl-17v: compact cards. A card keeps `MAX_CARD_ROWS` rows at most; the full list is in the inspect panel. The box is
 * as wide as the widest row it can show, so the longest of the cut rows stands in for them.
 */
export function capAttrRows(
  rows: Record<string, string[]>,
  max = MAX_CARD_ROWS,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(rows).map(([id, r]) => {
      if (r.length <= max) return [id, r];
      const rest = r.slice(max - 1);
      const widest = rest.reduce((a, b) => (b.length > a.length ? b : a), '');
      return [id, [...r.slice(0, max - 1), widest]];
    }),
  );
}

export async function mountTwoPane(
  host: HTMLElement,
  model: GraphModel,
  log: EventLog,
  opts: TwoPaneOptions = {},
): Promise<TwoPaneController> {
  const doc = host.ownerDocument;
  const entries = shelfOrder(model, log);
  const entryOf = new Map<string, ShelfEntry>(entries.map((e) => [e.node, e]));
  // plain named values (svl-o6m): cards with no box in the graph; they are drawn here, not by the diagram code
  const valueOf = new Map<string, ValueCard>(
    entries.flatMap((e) => (e.value ? [[e.node, e.value] as [string, ValueCard]] : [])),
  );

  // one ELK run for the size (and ports) of every box; the wires are drawn by `planStage`, not by ELK
  const attrRows = capAttrRows(attrRowsFor(model, log));
  // svl-waq: the boxes of the stage (and the import and def cards) as this view draws them: a call box without its
  // ports (the wires enter and leave at its sides and carry the parameter names), a long expression cut short
  const synth: GraphModel = {
    nodes: model.nodes
      .filter((n) => STAGEABLE.has(n.kind) && n.kind !== 'instance')
      .map((n) => stageNode({ ...n, parent: null } as GNode)),
    edges: [],
    steps: [],
  };
  const boxModel: GraphModel = {
    ...model,
    nodes: model.nodes.map((n) => (n.kind === 'instance' ? n : stageNode(n))),
  };
  const laidBoxes: Laid = await layout(synth, {
    attrRows,
    measure: opts.measure,
    elk: opts.elk,
    stackModule: true,
  });
  // Instance cards (svl-faf) are the full diagram's compound box: the instance with its method boxes inside
  // and the "more methods" row, laid out by the same code (`layout`, compact spacing). The method boxes
  // are stripped of their ports (no wires on the shelf) and chained top to bottom so they stack.
  const instIds = new Set(model.nodes.filter((n) => n.kind === 'instance').map((n) => n.id));
  const methodsOf = new Map<string, CallNode[]>();
  for (const n of model.nodes)
    if (n.kind === 'call' && n.parent !== null && instIds.has(n.parent)) {
      const l = methodsOf.get(n.parent);
      if (l) l.push(n);
      else methodsOf.set(n.parent, [n]);
    }
  // svl-44t: the box each folded temporary would have, so that its card can be drawn without changing the model
  const chipNodes = model.edges.flatMap((e) => (e.chip ? [e.chip.node] : []));
  const boxesOfChips = chipNodes.length ? chipBoxes(log) : new Map<string, InstanceNode>();
  const chips = new Map<string, InstanceNode>(
    chipNodes.flatMap((id) => {
      const n = boxesOfChips.get(id);
      return n ? [[id, n] as [string, InstanceNode]] : [];
    }),
  );
  const withChips: GraphModel = { ...model, nodes: [...model.nodes, ...chips.values()] };
  Object.assign(
    attrRows,
    capAttrRows(attrRowsFor({ ...withChips, nodes: [...chips.values()] }, log)),
  );
  const cardNodes: GNode[] = [...chips.values()];
  const cardEdges: GEdge[] = [];
  for (const n of model.nodes) {
    if (n.kind === 'instance') cardNodes.push(n);
    else if (n.kind === 'call' && n.parent !== null && instIds.has(n.parent))
      cardNodes.push({ ...n, inPorts: [], outPorts: [] });
  }
  for (const [inst, kids] of methodsOf) {
    const cols = methodColumns(kids.length);
    kids.forEach((k, i) => {
      if (i >= cols)
        cardEdges.push({
          id: `${inst}:stack:${i}`,
          from: { node: kids[i - cols]!.id, port: null },
          to: { node: k.id, port: null },
          dashed: false,
          uses: [],
          nameLabel: null,
        });
    });
  }
  const cardModel: GraphModel = { nodes: cardNodes, edges: [], steps: model.steps };
  const laidCards: Laid = await layout(
    { ...cardModel, edges: cardEdges },
    {
      attrRows,
      moreMethods: moreMethodsFor(withChips, log),
      measure: opts.measure,
      elk: opts.elk,
      compact: true,
    },
  );
  const laid: Laid = {
    ...laidBoxes,
    nodes: { ...laidBoxes.nodes, ...pick(laidCards.nodes, instIds) },
  };
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const visualSize = (id: string): Size => {
    const v = valueOf.get(id);
    if (v) return valueCardSize(v);
    const ln = laid.nodes[id];
    return ln ? { w: ln.w, h: ln.h } : { w: 60, h: 24 };
  };
  const boxSize = (id: string): BoxSize => visualSize(id);

  const shelfW = Math.max(0, ...entries.map((e) => visualSize(e.node).w + CARD_PAD.l + CARD_PAD.r));

  const packages = nodePackages(withChips, log);
  const root = el(doc, 'div', 'md-twopane');
  const stageSec = el(doc, 'section', 'md-stage');
  stageSec.setAttribute('aria-label', 'Current line');
  const stageNotes = el(doc, 'div', 'md-stage-notes');
  stageNotes.setAttribute('aria-live', 'polite');
  const canvas = el(doc, 'div', 'md-stage-canvas');
  const stageEmpty = el(doc, 'p', 'md-stage-empty', 'Step to a line to see what it does here.');
  const wiresSvg = sv(
    doc,
    'svg',
    { 'aria-hidden': 'true', tabindex: -1 },
    'md-diagram md-stage-wires',
  );
  const valuesEl = el(doc, 'div', 'md-stage-values');
  canvas.append(wiresSvg, valuesEl);
  stageSec.append(stageNotes, stageEmpty, canvas);
  const shelfSec = el(doc, 'section', 'md-shelf-sec');
  shelfSec.setAttribute('aria-label', 'Objects');
  const shelfHead = el(doc, 'h3', 'md-shelf-title', 'Objects');
  const shelf = el(doc, 'div', 'md-shelf');
  shelf.setAttribute('role', 'list');
  shelfSec.append(shelfHead, shelf);
  root.append(stageSec, shelfSec);
  host.append(root);

  const mountOpts: MountOptions = {
    packages,
    onSelectNode: (id) => opts.onSelectNode?.(id),
    onHoverEdge: () => undefined,
    onClickEdge: () => undefined,
    onOpenDocs:
      opts.onOpenDocs &&
      ((target, nodeId) => {
        // a callee's card on the stage is the call box: it documents the call, not the block on the shelf
        const call = calledBy(nodeId);
        const own = call && nodeDocTarget(model, call);
        if (own) opts.onOpenDocs!(own, call.id);
        else opts.onOpenDocs!(withModule(target, nodeId), nodeId);
      }),
  };
  /**
   * An instance card draws a graph without the constructor box, which says where the class comes from:
   * take that from the whole graph.
   */
  function withModule(target: MethodDocTarget, nodeId: string): MethodDocTarget {
    const n = byId.get(nodeId) ?? chips.get(nodeId);
    if (n?.kind !== 'instance') return target;
    const { module, site } = methodDocTarget(model, n, '');
    return { ...target, module: module ?? target.module, ...(site !== undefined && { site }) };
  }
  /** The call whose box the card of `nodeId` is now, if it is a callee's card standing on the stage. */
  function calledBy(nodeId: string): GNode | undefined {
    for (const { item, card } of onStage.values()) {
      if (card?.node !== nodeId || item.participant.role !== 'callee') continue;
      const pc = item.call === undefined ? plan : plan?.calls?.find((c) => c.call === item.call);
      if (!pc?.calleeBox) continue;
      return byId.get(stageOf(item)?.node ?? '');
    }
    return undefined;
  }

  /** The names a value card shows are those holding the value at the step: `a, b = 1.43` (event null: the end of the run). */
  function paintValue(box: HTMLElement, value: ValueCard, event: number | null): void {
    const names = valueNames(value, event);
    const shown = valueCardText(value, names.length ? names : [value.name]);
    box.firstElementChild!.textContent = valueCardShown(value, names.length ? names : [value.name]);
    box.title = `${shown}${value.type ? ` (${value.type})` : ''}${
      value.text !== null && reprTruncated(value.text) ? ', shortened' : ''
    }`;
    const label = `value ${shown}${value.type ? `, ${value.type}` : ''}`.replace(
      /\.\.\.|…/g,
      ' and more',
    );
    box.setAttribute('aria-label', label);
    box.dataset.label = label;
  }
  const cards = new Map<string, Card>();
  /** A box of the diagram mounted in `wrap`; its focus targets leave the Tab order (see `rove`). */
  const mountBox = (
    wrap: HTMLElement,
    graph: GraphModel,
    nodes: Record<string, LaidNode>,
    width: number,
    height: number,
  ): DiagramController => {
    const ctl = mount(wrap, mountOpts);
    ctl.setGraph(graph, { width, height, nodes, edges: {}, labels: {}, dropped: 0 });
    // the card's focus target is its box (labelled per step in `setStep`); the svg itself is no landmark
    ctl.svg?.removeAttribute('aria-label');
    ctl.svg?.setAttribute('role', 'presentation');
    ctl.svg?.setAttribute('tabindex', '-1'); // some browsers put an svg root in the Tab order
    // roving: see `rove`. Method boxes and the "more methods" button inside the card are reached from the
    // card's box with the arrow keys (see `innerKey`), not by Tab.
    for (const g of wrap.querySelectorAll('.md-node, .md-more-ctl'))
      g.setAttribute('tabindex', '-1');
    return ctl;
  };
  /** `l` moved by (`dx`, `dy`), ports too. */
  const shifted = (l: LaidNode, dx: number, dy: number): LaidNode => ({
    ...l,
    x: l.x + dx,
    y: l.y + dy,
    ports: Object.fromEntries(
      Object.entries(l.ports).map(([k, p]) => [k, { ...p, x: p.x + dx, y: p.y + dy }]),
    ),
  });
  const makeCard = (key: string, node: string, object: string | null): Card => {
    const existing = cards.get(key);
    if (existing) return existing;
    const ln = laid.nodes[node];
    const wrap = el(doc, 'div', 'md-card');
    const value = valueOf.get(node);
    wrap.dataset.card = key;
    wrap.dataset.node = node;
    if (object !== null) wrap.dataset.object = object;
    let ctl: DiagramController | null = null;
    const size = visualSize(node);
    wrap.style.width = `${size.w + CARD_PAD.l + CARD_PAD.r}px`;
    wrap.style.height = `${size.h + CARD_PAD.t + CARD_PAD.b}px`;
    if (value) {
      // a plain value: a light box with `name = value`, solid outline (an instance's is a full card; a chip's is dashed)
      const box = el(doc, 'div', 'md-vcard');
      box.append(el(doc, 'span', 'md-vcard-text'));
      box.dataset.node = node;
      box.style.left = `${CARD_PAD.l}px`;
      box.style.top = `${CARD_PAD.t}px`;
      box.style.width = `${size.w}px`;
      box.style.height = `${size.h}px`;
      box.setAttribute('role', 'group');
      paintValue(box, value, null);
      wrap.append(box);
    } else if (ln) {
      const dx = CARD_PAD.l - ln.x;
      const dy = CARD_PAD.t - ln.y;
      const nodes: Record<string, LaidNode> = { [node]: shifted(ln, dx, dy) };
      // an instance's method boxes sit inside it (their layout is relative to the instance, like the full view)
      for (const k of methodsOf.get(node) ?? [])
        if (laidCards.nodes[k.id]) nodes[k.id] = shifted(laidCards.nodes[k.id]!, dx, dy);
      ctl = mountBox(
        wrap,
        instIds.has(node) ? cardModel : boxModel,
        nodes,
        size.w + CARD_PAD.l + CARD_PAD.r,
        size.h + CARD_PAD.t + CARD_PAD.b,
      );
    }
    const c: Card = { key, node, object, wrap, ctl, size };
    cards.set(key, c);
    return c;
  };

  // shelf slots, in creation order; all hidden until their entry is on the shelf
  interface Slot {
    entry: ShelfEntry;
    el: HTMLElement;
    ph: HTMLElement;
    cap: HTMLElement;
    card: Card;
  }
  const slots = new Map<string, Slot>();
  for (const e of entries) {
    const card = makeCard(e.node, e.node, null);
    const slotEl = el(doc, 'div', 'md-slot');
    slotEl.setAttribute('role', 'listitem');
    slotEl.dataset.slot = e.node;
    slotEl.hidden = true;
    const ph = el(doc, 'div', 'md-slot-ph');
    ph.hidden = true;
    // svl-17v: a compact chip of one line, not a blank box the size of the card. Only the name: the dashed, unfilled
    // outline says the object is in use (svl-4h6). The card's own padding still becomes its margin, so the shelf
    // keeps its flow; the chip is as wide as its name needs.
    const label = e.value ? e.value.name : byId.get(e.node) ? slotLabel(byId.get(e.node)!) : e.node;
    const said = `${label}, in use in the current line`;
    ph.style.width = `${Math.max(PH_MIN_W, Math.ceil(label.length * 8) + 28)}px`;
    ph.style.height = `${PH_MAX_H}px`;
    ph.style.margin = `${CARD_PAD.t}px ${CARD_PAD.r}px ${CARD_PAD.b}px ${CARD_PAD.l}px`;
    ph.title = said;
    // the outline cannot be heard: `img` lets the chip carry a name (a plain div may not have one)
    ph.setAttribute('role', 'img');
    ph.setAttribute('aria-label', said);
    ph.append(el(doc, 'span', 'md-slot-ph-name', label));
    const cap = el(doc, 'div', 'md-slot-cap');
    cap.hidden = true;
    slotEl.append(card.wrap, ph, cap);
    shelf.append(slotEl);
    slots.set(e.node, { entry: e, el: slotEl, ph, cap, card });
  }

  const chipEls = new Map<string, HTMLElement>();
  // svl-44t: the temporaries shown as cards, and the card bodies made so far (by chip key)
  let openChips: ReadonlySet<string> = new Set(opts.open);
  const chipBodies = new Map<string, { el: HTMLElement; ctl: DiagramController; node: string }>();
  const isOpen = (p: StageParticipant): boolean =>
    p.kind === 'chip' && openChips.has(p.node) && laidCards.nodes[p.node] !== undefined;
  const openSize = (node: string): Size => {
    const ln = laidCards.nodes[node]!;
    return {
      w: Math.max(OPEN_CHIP.minW, ln.w + 2 * OPEN_CHIP.pad),
      h: ln.h + OPEN_CHIP.head + OPEN_CHIP.pad,
    };
  };
  const markerId = `md-arrow-tp-${uid++}`;
  let current = 0;
  let plan: StagePlan | null = null;
  // the call boxes drawn as cards of their own (not the methods inside an owner's card), by card, with their rect
  let boxCards = new Map<Card, Rect>();
  let lineNow: LineStageModel | null = null;
  let hovered: string | null = null;
  let onStage = new Map<string, { card: Card | null; item: PlanItem }>();
  let destroyed = false;

  /**
   * svl-a9e: a method call whose owner is an instance on the stage is drawn inside the owner's card (the
   * method box is already there, as in the full diagram). Null for every other step: functions,
   * constructors, a method on a temporary (a chip owner: the method is a top-level box with a `self` port) or
   * on a scalar, and a call whose owner was cut from the graph. The method box keeps its shelf size and has no
   * ports in the card (a port would change the card's size and break the shelf/stage FLIP); the wires end on
   * its left and right edges and carry the parameter names.
   */
  const nestedFor = (stage: StageModel): NestedBox | null => {
    const n = byId.get(stage.node);
    if (stage.kind !== 'call' || !n || n.kind !== 'call' || n.parent === null) return null;
    if (!instIds.has(n.parent)) return null;
    const own = stage.participants.find(
      (p) => p.kind === 'instance' && p.role === 'owner' && p.node === n.parent,
    );
    const m = laidCards.nodes[n.id];
    const o = laidCards.nodes[n.parent];
    if (!own || !m || !o) return null;
    return { rect: { x: m.x - o.x, y: m.y - o.y, w: m.w, h: m.h } };
  };
  const stageCardOf = (p: StageParticipant): Card | null => {
    if (p.kind === 'chip') return null;
    const e = entryOf.get(p.node);
    if (!e) return null;
    if (e.objects > 1 && p.object !== null)
      return makeCard(`${p.node}#${p.object}`, p.node, p.object);
    return makeCard(p.node, p.node, null);
  };
  /**
   * A temporary's element: a dashed frame holding its one control (a button, the same element whether it is a
   * chip or a card, so focus stays on it) and, when shown as a card, the box it would have.
   */
  const chipEl = (key: string, p: StageParticipant): HTMLElement => {
    let c = chipEls.get(key);
    if (!c) {
      c = el(doc, 'div', 'md-chipcard');
      c.dataset.card = key;
      const b = el(doc, 'button', 'md-chip-toggle');
      b.type = 'button';
      b.dataset.chip = p.node;
      c.append(b);
      chipEls.set(key, c);
    }
    const toggle = c.querySelector<HTMLButtonElement>(':scope > .md-chip-toggle')!;
    const label = chipLabel(p) || 'temporary';
    const shown = isOpen(p);
    c.classList.toggle('md-chip-open', shown);
    toggle.setAttribute('aria-expanded', String(shown));
    // the sign and the word say what the control does; neither depends on colour
    const sign = el(doc, 'span', 'md-chip-sign', shown ? '\u2212 ' : '+ ');
    sign.setAttribute('aria-hidden', 'true');
    const cue = el(doc, 'span', 'md-chipcard-cue', shown ? 'temporary' : 'temporary: ');
    const first = el(doc, 'span');
    first.append(sign, cue);
    toggle.replaceChildren(first, ...(shown ? [] : [el(doc, 'span', '', label)]));
    c.setAttribute('aria-label', `temporary ${label}, not named`);
    tagChip(c, p, log);
    // the frame carries the module's edge; the control carries the name
    const hint = shown ? 'Fold back to a chip' : 'Show as a card';
    toggle.title = c.title ? `${hint} (${c.title})` : hint;
    toggle.setAttribute('aria-label', c.getAttribute('aria-label')!);
    c.removeAttribute('aria-label');
    c.removeAttribute('title');
    let body = chipBodies.get(key);
    if (!shown) body?.el.remove();
    else {
      if (!body) {
        const node = chips.get(p.node)!;
        const wrap = el(doc, 'div', 'md-chip-body');
        wrap.dataset.node = p.node;
        const size = openSize(p.node);
        const ln = laidCards.nodes[p.node]!;
        const at = shifted(ln, (size.w - ln.w) / 2 - ln.x, OPEN_CHIP.head - ln.y);
        const ctl = mountBox(
          wrap,
          { nodes: [node], edges: [], steps: model.steps },
          { [p.node]: at },
          size.w,
          size.h,
        );
        body = { el: wrap, ctl, node: p.node };
        chipBodies.set(key, body);
      }
      c.append(body.el);
    }
    return c;
  };
  const chipLabel = (p: StageParticipant): string =>
    p.chip ? `${p.chip.type}${p.chip.shape ? ` (${p.chip.shape.join(', ')})` : ''}` : '';
  // two lines, `temporary:` over the type, so a chain of calls stays narrow
  const chipSize = (p: StageParticipant): Size => ({
    w: Math.ceil(Math.max(chipLabel(p).length, '+ temporary:'.length) * 7.2) + 20,
    h: 36,
  });

  // FLIP: running animations are cancelled when the next step starts. The DOM already holds the final state
  // (an animation only offsets it), so cancelling "finishes it instantly".
  let running: Animation[] = [];
  const restores: (() => void)[] = [];
  let wireKeys = new Set<string>(); // the wires drawn by the last step
  let drawnWires: PlanWire[] = []; // svl-jhe: the plan wires drawn by the last step
  let drawnScope = ''; // ... and the line group they belonged to
  const wireScope = (): string => lineNow?.calls[0]?.stage.node ?? '';
  const finishAnimations = (): void => {
    for (const a of running) a.cancel();
    running = [];
    for (const r of restores.splice(0)) r();
  };
  const reducedMotion = (): boolean =>
    doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  const allCards = (): [string, HTMLElement][] => [
    ...[...cards].map(([k, c]) => [k, c.wrap] as [string, HTMLElement]),
    ...chipEls,
  ];
  const measureCards = (): { abs: Map<string, Rect | null>; rel: Map<string, Rect | null> } => {
    const abs = new Map<string, Rect | null>();
    const rel = new Map<string, Rect | null>();
    const sh = shelf.getBoundingClientRect();
    for (const [k, w] of allCards()) {
      rel.set(k, null);
      if (!w.isConnected || w.closest('[hidden]')) abs.set(k, null);
      else {
        const r = w.getBoundingClientRect();
        abs.set(k, { x: r.left, y: r.top, w: r.width, h: r.height });
        if (shelf.contains(w))
          rel.set(k, { x: r.left - sh.left, y: r.top - sh.top, w: r.width, h: r.height });
      }
    }
    return { abs, rel };
  };
  /**
   * The host's CSS zoom on the stage: lengths of anything inside it, a fixed card's `left`/`top` and its
   * transforms too, are in zoomed units. Cards on the shelf are outside it.
   */
  const zoomOf = (w: HTMLElement): number => {
    if (!canvas.contains(w)) return 1;
    const z = Number.parseFloat(doc.defaultView?.getComputedStyle(canvas).zoom ?? '1');
    return Number.isFinite(z) && z > 0 ? z : 1;
  };
  const play = (
    target: Element,
    frames: Keyframe[],
    lifted?: Rect | null,
    timing: { delay?: number; duration?: number } = {},
  ): void => {
    if (typeof target.animate !== 'function') return;
    const delay = timing.delay ?? 0;
    // a delayed animation holds its first frame while it waits (the later phase's cards stay where they were)
    const anim = target.animate(frames, {
      duration: timing.duration ?? MOVE_MS,
      easing: 'ease-out',
      ...(delay > 0 ? { delay, fill: 'backwards' as const } : {}),
    });
    running.push(anim);
    if (lifted && target instanceof HTMLElement) {
      const restore = lift(target, lifted, zoomOf(target));
      anim.onfinish = restore;
      restores.push(restore);
    }
  };
  // While a card flies it is drawn above everything: `position: fixed` at its final place (the stage clips
  // its overflow, so a card flying out of or into it would be cut) with a top z-index. A placeholder of the
  // same size keeps its shelf slot from collapsing. The restore puts the inline styles back exactly.
  const lift = (w: HTMLElement, at: Rect, zoom: number): (() => void) => {
    const keep = ['position', 'left', 'top', 'zIndex'].map(
      (k) => [k, w.style.getPropertyValue(k === 'zIndex' ? 'z-index' : k)] as const,
    );
    let ph: HTMLElement | null = null;
    if (w.parentElement?.classList.contains('md-slot')) {
      ph = el(doc, 'div', 'md-fly-ph');
      ph.setAttribute('aria-hidden', 'true');
      ph.style.width = w.style.width;
      ph.style.height = w.style.height;
      w.before(ph);
    }
    w.style.position = 'fixed';
    w.style.left = `${at.x / zoom}px`;
    w.style.top = `${at.y / zoom}px`;
    w.style.zIndex = String(FLY_Z);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      ph?.remove();
      for (const [k, v] of keep) {
        const prop = k === 'zIndex' ? 'z-index' : k;
        if (v) w.style.setProperty(prop, v);
        else w.style.removeProperty(prop);
      }
    };
  };

  /** The stage of the current call: the line group's current call, else the step's. */
  const currentStage = (): StageModel | null => {
    const pc = plan?.calls?.find((c) => c.current);
    return pc && lineNow ? (lineNow.calls[pc.call]?.stage ?? null) : stageAt(model, log, current);
  };
  /**
   * svl-8rx: the cards that are outputs or created objects of the current call (a line group: only the current
   * call's; earlier calls' outputs are on the stage already), by card key.
   */
  const outputKeys = (): Set<string> => {
    const keys = new Set<string>();
    const cur = plan?.calls?.find((c) => c.current);
    for (const it of plan?.items ?? [])
      if (
        (it.participant.role === 'output' || it.participant.role === 'created') &&
        (cur === undefined || it.call === undefined || it.call === cur.call)
      )
        keys.add(it.key);
    return keys;
  };
  /** The element that is the call box now: the callee's card, the method's box inside its owner, or the call's own card. */
  const callBoxEl = (): Element | null => {
    const sg = currentStage();
    if (!plan || !sg) return null;
    const cur = plan.calls?.find((c) => c.current);
    const node = cur ? cur.node : sg.node;
    const callee = cur ? cur.calleeBox === true : plan.calleeBox === true;
    const nested = cur ? cur.nested : plan.nested === true;
    if (callee) {
      for (const [k, v] of onStage)
        if (
          v.item.participant.role === 'callee' &&
          (cur === undefined || v.item.call === undefined || v.item.call === cur.call)
        )
          return (v.card?.wrap ?? chipEls.get(k)) || null;
      return null;
    }
    if (nested) {
      for (const g of canvas.querySelectorAll('.md-node'))
        if (g.getAttribute('data-node') === node) return g;
      return null;
    }
    for (const bc of boxCards.keys()) if (bc.node === node) return bc.wrap;
    return null;
  };
  const rectOf = (e: Element | null): Rect | null => {
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return r.width > 0 || r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  };

  /** See `TwoPaneController.hover`. */
  function applyHover(): void {
    for (const r of root.querySelectorAll('.md-cursor-ring')) r.remove();
    for (const g of root.querySelectorAll('.md-node.md-cursor')) g.classList.remove('md-cursor');
    const id = hovered;
    if (id === null) return;
    const shown = (region: Element): Element[] =>
      [...region.querySelectorAll('.md-node')].filter(
        (g) => g.getAttribute('data-node') === id && !g.closest('[hidden], .md-hidden'),
      );
    let found = shown(canvas);
    // a call drawn as its function's or class's own card (svl-u3v) has no box of its own
    const pc = plan?.calls?.find((c) => c.node === id);
    const asCallee = pc
      ? pc.calleeBox === true
      : plan?.calleeBox === true && currentStage()?.node === id;
    if (found.length === 0 && asCallee)
      for (const [key, v] of onStage) {
        if (v.item.participant.role !== 'callee') continue;
        if (pc && v.item.call !== undefined && v.item.call !== pc.call) continue;
        const wrap = v.card?.wrap ?? chipEls.get(key);
        const g = wrap ? focusOf(wrap) : null;
        if (g) found = [g];
      }
    if (found.length === 0) found = shown(shelf);
    for (const g of found) {
      g.classList.add('md-cursor');
      const focus = g.querySelector(':scope > .md-focus-ring');
      if (!focus) continue;
      // outside the focus ring, so that both show
      const ring = focus.cloneNode() as Element;
      ring.setAttribute('class', 'md-cursor-ring');
      const grow = (name: string, by: number): void =>
        ring.setAttribute(name, String(Number(ring.getAttribute(name)) + by));
      grow('x', -CURSOR_GAP);
      grow('y', -CURSOR_GAP);
      grow('width', 2 * CURSOR_GAP);
      grow('height', 2 * CURSOR_GAP);
      g.append(ring);
    }
  }

  function setStep(step: number, sopts: SetStepOptions = {}): void {
    if (destroyed) return;
    finishAnimations();
    const same = Math.trunc(step) === current;
    const flip = sopts.animate === true && !reducedMotion();
    const before = flip ? measureCards() : null;
    // stepping back: what the step being left made, and where it came from, is read before the DOM changes
    const reverse = Number.isNaN(step) ? false : step < current;
    const left =
      before && reverse
        ? {
            outputs: outputKeys(),
            box: rectOf(callBoxEl()),
            clones: new Map<string, HTMLElement>(),
          }
        : null;
    if (left)
      for (const key of left.outputs) {
        const w = onStage.get(key)?.card?.wrap ?? chipEls.get(key);
        if (w && w.isConnected && !w.hidden) left.clones.set(key, w.cloneNode(true) as HTMLElement);
      }
    const total = model.steps.length;
    current = Number.isNaN(step) ? 0 : Math.max(0, Math.min(total, Math.trunc(step)));
    const st = stateAt(model, log, current);
    const stage = stageAt(model, log, current);
    const line = lineStageAt(model, log, current);
    lineNow = line;
    const onShelf = new Map(shelfAt(model, current, log).map((s) => [s.node, s]));
    const active = doc.activeElement;
    const hadFocus = active !== null && root.contains(active);

    // 1. the plan
    plan = null;
    onStage = new Map();
    if (stage) {
      const merged = (p: StageParticipant): boolean =>
        p.kind !== 'chip' && (entryOf.get(p.node)?.objects ?? 0) > 1;
      const sizeOf = (p: StageParticipant): Size =>
        p.kind !== 'chip'
          ? visualSize(p.node) // a value card's size is `valueCardSize`
          : isOpen(p)
            ? openSize(p.node)
            : chipSize(p);
      const boxOf = (sg: StageModel, calleeOk = true): BoxSize | null => {
        if (!(
          (sg.kind === 'call' || sg.kind === 'expr' || sg.kind === 'store') &&
          laid.nodes[sg.node]
        ))
          return null;
        // svl-u3v: a call whose callee block is certain is drawn as that block's card, with the call's name under it
        const cp = sg.participants.find(
          (p) => p.role === 'callee' && (p.kind === 'import' || p.kind === 'def'),
        );
        const cn = byId.get(sg.node);
        if (calleeOk && cp && cn?.kind === 'call' && laid.nodes[cp.node]) {
          return {
            ...visualSize(cp.node),
            callee: true,
            // the call's name, unless the card already says it (`train_test_split`, `LinearRegression`)
            ...((byId.get(cp.node) as { name?: string } | undefined)?.name !== cn.name
              ? { label: cn.name }
              : {}),
          };
        }
        return boxSize(sg.node);
      };
      // svl-qol: every call of the line that has run stays; a line of one call is laid out as before
      // svl-waq: a line is planned as far as it is known to run, and shown as far as it has run
      const end = line ? lineEnd(model, log, current) : current;
      const whole = end > current ? lineStageAt(model, log, end) : line;
      try {
        const planOpts: StageOptions = {
          pane: opts.pane?.(shelfW) ?? null,
          nameOf: (p) => {
            const n = byId.get(p.node);
            return p.kind === 'instance' && n?.kind === 'instance'
              ? (n.varName ?? n.className)
              : (p.param ?? '');
          },
        };
        const planOf = (l: LineStageModel): StagePlan | null =>
          planLine(l, sizeOf, boxOf, (sg) => nestedFor(sg), merged, log, planOpts);
        // svl-qol: every call of the line that has run stays; a line of one call is laid out as before
        if (line && whole && whole.calls.length > 1) {
          const all = planOf(whole);
          if (all)
            plan = planPart(all, whole, line.calls.length, merged, planOpts.pane ?? undefined);
          else if (line.calls.length > 1) plan = planOf(line);
        }
        plan ??= planStage(stage, sizeOf, boxOf(stage), merged, log, nestedFor(stage), planOpts);
      } catch (e) {
        // a layout bug must not take the page down: the step's cards in one row, without boxes or wires
        console.error('The stage could not be laid out', e);
        plan = planStage(stage, sizeOf, null, merged, log);
      }
      for (const it of plan.items)
        onStage.set(it.key, { card: stageCardOf(it.participant), item: it });
    }
    // a method drawn inside its owner's card has no card of its own
    boxCards = new Map();
    if (plan && stage) {
      if (plan.calls) {
        for (const pc of plan.calls)
          if (!pc.nested && !pc.calleeBox) boxCards.set(makeCard(pc.node, pc.node, null), pc.rect);
      } else if (plan.box && !plan.nested && !plan.calleeBox)
        boxCards.set(makeCard(stage.node, stage.node, null), plan.box);
    }
    canvas.classList.toggle(
      'md-nested',
      plan?.nested === true || plan?.calls?.some((c) => c.nested) === true,
    );
    /** The call that made a nested method box show (for its accessible name): the group's, else the step's. */
    const callOf = new Map<string, { stage: StageModel; current: boolean }>();
    if (line && plan?.calls)
      for (const pc of plan.calls)
        if (pc.nested)
          callOf.set(pc.node, { stage: line.calls[pc.call]!.stage, current: pc.current });
    if (stage && plan?.nested && !plan.calls) callOf.set(stage.node, { stage, current: true });

    // 2. put every element where it belongs
    for (const slot of slots.values()) {
      const e = slot.entry;
      const shown = onShelf.get(e.node);
      const here = onStage.get(e.node); // a single-object card on the stage leaves its slot
      slot.el.hidden = !shown;
      slot.ph.hidden = !(shown && here);
      slot.el.dataset.state = shown ? (here ? 'stage' : 'shelf') : 'hidden';
      if (!here) {
        // back from the stage: drop the stage offset (`place`), or the card is drawn away from its slot
        const s = slot.card.wrap.style;
        s.removeProperty('position');
        s.removeProperty('left');
        s.removeProperty('top');
        slot.el.prepend(slot.card.wrap);
      } else if (slot.card.wrap.parentElement === slot.el) slot.card.wrap.remove();
      const n = byId.get(e.node);
      if (shown && n?.kind === 'instance' && e.objects > 1) {
        slot.cap.hidden = false;
        slot.cap.textContent =
          shown.filled >= e.objects
            ? `${e.objects} objects`
            : `${shown.filled} of ${e.objects} objects`;
      } else slot.cap.hidden = true;
    }
    for (const c of cards.values()) c.wrap.classList.remove('md-on-stage', 'md-past');
    for (const [key, c] of chipEls) if (!onStage.has(key)) c.remove();
    // svl-17v: what an earlier call of the line made or used, and the current call does not, is de-emphasised
    const curCallNow = plan?.calls?.find((pc) => pc.current);
    const curKeys = new Set(
      (stage?.participants ?? []).map((p) =>
        cardKey(p, p.kind !== 'chip' && (entryOf.get(p.node)?.objects ?? 0) > 1),
      ),
    );
    for (const c of chipEls.values()) c.classList.remove('md-past');
    for (const [key, s] of onStage) {
      const wrap = s.card ? s.card.wrap : chipEl(key, s.item.participant);
      canvas.append(wrap);
      wrap.classList.add('md-on-stage');
      wrap.classList.toggle(
        'md-past',
        curCallNow !== undefined &&
          s.item.call !== undefined &&
          s.item.call < curCallNow.call &&
          !curKeys.has(key),
      );
      place(wrap, s.item.rect, s.card !== null);
    }
    for (const [bc, rect] of boxCards) {
      canvas.append(bc.wrap);
      bc.wrap.classList.add('md-on-stage');
      bc.wrap.classList.toggle(
        'md-past',
        plan?.calls?.some((pc) => pc.node === bc.node && !pc.current) === true,
      );
      place(bc.wrap, rect, true);
    }

    // 3. wires, values, notes
    // the wires of the step being left fade out (see `flyCards`); `drawWires` replaces them
    const oldWires = before ? [...wiresSvg.querySelectorAll('[data-wire]')] : [];
    const prevWires = drawnWires;
    const drawnScopeBefore = drawnScope;
    drawWires();
    // svl-jhe: wires on both stages stay visible and steady; only the others animate
    const keptIds = new Set(
      before
        ? diffWires(prevWires, plan?.wires ?? [], drawnScopeBefore, wireScope()).kept.map((w) =>
            wireId(w, wireScope()),
          )
        : [],
    );
    drawValues(stage);
    drawLabels();
    stageEmpty.hidden = stage !== null;
    canvas.hidden = stage === null;
    notes(stage);

    // 4. card state
    const curCall = plan?.calls?.find((pc) => pc.current);
    const currentCallee =
      plan?.calleeBox && (!plan.calls || curCall?.calleeBox)
        ? (stage?.participants.find((p) => p.role === 'callee')?.node ?? null)
        : null;
    const stageIds = new Set<string>();
    if (stage) {
      for (const s of onStage.values()) if (s.card) stageIds.add(s.card.node);
      for (const bc of boxCards.keys()) stageIds.add(bc.node);
    }
    const owns = new Set<string>();
    for (const p of stage?.participants ?? [])
      if (p.changed && p.kind === 'instance') owns.add(p.node);
    for (const c of cards.values()) {
      const stageCard = [...onStage.values()].find((s) => s.card === c);
      const isBox = boxCards.has(c) && !stageCard;
      const visible = new Set<string>();
      let objectBadge = new Map<string, { k: number; n: number }>();
      const versionOf = new Map<string, Token>();
      if (stageCard) {
        visible.add(c.node);
        // the version after the line's latest call that used the object
        let p = stageCard.item.participant;
        for (const lc of line?.calls ?? [])
          for (const q of lc.stage.participants)
            if (
              q.kind === 'instance' &&
              q.node === p.node &&
              q.object === p.object &&
              (q.after ?? q.token)
            )
              p = q;
        const tok = p.after ?? p.token;
        if (tok) versionOf.set(c.node, tok);
        if (p.objectOf) objectBadge = new Map([[c.node, p.objectOf]]);
      } else if (isBox) visible.add(c.node);
      else if (c.object === null && onShelf.has(c.node) && !onStage.has(c.node))
        visible.add(c.node);
      // the method boxes drawn in the instance, as in the full diagram: shown from its creation on, with the
      // "not called yet" cue until their first call (`visibleNodes` says which, at this step)
      if (visible.has(c.node))
        for (const k of methodsOf.get(c.node) ?? [])
          if (st.visibleNodes.has(k.id)) visible.add(k.id);
      const state: StepState = {
        ...st,
        visibleNodes: visible,
        objectBadge,
        // the callee's card is the call box: it carries the highlight of the current call
        ...(stageCard && c.node === currentCallee ? { currentNode: c.node } : {}),
      };
      c.ctl?.setState(state, log, { owns, versionOf });
      // a method drawn as a call box of its own (the fallback of a line, or a method whose owner is not on the
      // stage) is the current call there: its box inside the owner's card is shown as called, not current
      for (const bc of boxCards.keys()) {
        if (bc === c) continue;
        for (const g of c.wrap.querySelectorAll(`.md-node[data-node="${bc.node}"]`)) {
          g.classList.remove('md-current');
          g.removeAttribute('aria-current');
          for (const e of g.querySelectorAll('.md-current')) e.classList.remove('md-current');
          const l = g.getAttribute('aria-label');
          if (l) g.setAttribute('aria-label', l.replace(/, current step$/, ''));
        }
      }
      c.wrap.hidden = visible.size === 0;
      // unique accessible names: what the card is and what it does on this line (the wires are not read out)
      const g = focusOf(c.wrap);
      // a value card's name is fixed text, not redrawn by `setState`: start from it again, or the suffixes pile up
      const vc = valueOf.get(c.node);
      if (g && vc)
        paintValue(g, vc, current === 0 || current === total ? null : model.steps[current - 1]!);
      else if (g?.dataset.label !== undefined) g.setAttribute('aria-label', g.dataset.label);
      if (g && !c.wrap.hidden) {
        const suffix = stageCard ? suffixOf(stageCard.item) : isBox ? boxSuffix(c) : 'on the shelf';
        const base = g.getAttribute('aria-label') ?? '';
        g.setAttribute('aria-label', `${base}, ${suffix}`);
        // a method box names the instance it belongs to (two cards can both have a `fit`)
        for (const m of innerMethods(c.wrap)) {
          let label = m.getAttribute('aria-label') ?? '';
          const call = stageCard ? callOf.get(m.getAttribute('data-node') ?? '') : undefined;
          if (call) {
            // a method of this line: what it was given, as the call box used to say
            const given = [
              ...call.stage.participants.filter((q) => q.role === 'input').map((q) => q.param),
              ...call.stage.values.filter((v) => v.role === 'input').map((v) => v.param),
            ].filter((x): x is string => !!x);
            label =
              label.replace(/, current step$/, '') +
              (call.current ? ', current call' : ', earlier call on this line') +
              (given.length ? `, inputs ${given.join(', ')}` : '');
          }
          // the instance's docs hint belongs to its own box, not to the name of a method in it
          m.setAttribute('aria-label', `${label}, in ${base.replace(DOCS_HINT, '')}`);
        }
        // I selects the card (the app opens the attribute panel); Enter still dives into its rows
        const keys = (g.getAttribute('aria-keyshortcuts') ?? '').split(' ').filter(Boolean);
        if (!keys.includes('I')) g.setAttribute('aria-keyshortcuts', [...keys, 'I'].join(' '));
      }
    }
    for (const [key, chip] of chipEls) {
      const it = onStage.get(key);
      if (!it) continue;
      const toggle = focusOf(chip)!;
      const suffix = suffixOf(it.item);
      toggle.setAttribute('aria-label', `${toggle.getAttribute('aria-label') ?? ''}, ${suffix}`);
      const body = chipBodies.get(key);
      const p = it.item.participant;
      if (!body || !isOpen(p)) continue;
      // the card shows the temporary as it was made: its own value, no badge, never the current box
      body.ctl.setState(
        {
          ...st,
          visibleNodes: new Set([body.node]),
          objectBadge: new Map(),
          aliases: new Map(),
          currentNode: null,
        },
        log,
        { owns: new Set(), versionOf: new Map(p.token ? [[body.node, p.token]] : []) },
      );
      const g = focusOf(body.el);
      if (!g) continue;
      const name = g.getAttribute('aria-label') ?? '';
      g.setAttribute('aria-label', `${name}, temporary, not named, ${suffix}`);
      g.setAttribute('aria-keyshortcuts', 'I');
    }
    rove();
    applyHover();
    // the host zooms the stage to this step's plan now, so the landing places measured below are final
    sopts.fit?.();
    if (before) flyCards(before, oldWires, left, keptIds, same);
    // a card that was re-parented loses focus: it keeps it, wherever it went
    if (
      hadFocus &&
      (active instanceof HTMLElement || active instanceof SVGElement) && // a card's box is an svg <g>
      active.isConnected &&
      doc.activeElement !== active
    )
      active.focus({ preventScroll: true });
    if (hadFocus && active instanceof HTMLElement && active.isConnected === false) {
      const again = root.querySelector('[tabindex="0"]');
      if (again instanceof HTMLElement && !root.contains(doc.activeElement)) again.focus();
    }
  }

  /**
   * The step animation, from the measured `before` to the DOM as it is now (already zoomed). Phases of MOVE_MS
   * each (svl-aut, svl-8rx), forward: 1) cards the step does not use go back to the shelf, the ones that stay on the
   * stage take their new places, and the old wires fade out; 2) the cards the step needs come onto the stage and
   * the input wires appear; 3) the step's outputs and created objects emerge from the call box (or fly in from the
   * shelf) and the output wires and values appear. Stepping back (`left`) mirrors it: 0) the outputs of the step
   * being left go back into the call box and off (or to the shelf), then phases 1 and 2 as before, and the wires
   * fade in last. A phase with nothing in it is skipped. Later phases are the same animation with a delay (it holds
   * its first frame while it waits), so cancelling any animation finishes everything: the DOM already holds the
   * final state.
   */
  function flyCards(
    before: { abs: Map<string, Rect | null>; rel: Map<string, Rect | null> },
    oldWires: Element[],
    left: { outputs: Set<string>; box: Rect | null; clones: Map<string, HTMLElement> } | null,
    keptIds: ReadonlySet<string>,
    same: boolean,
  ): void {
    const byKey = new Map(allCards());
    const after = measureCards();
    const reverse = left !== null;
    const outs = left ? left.outputs : outputKeys();
    const moves = planMoves(
      before.abs,
      after.abs,
      { before: before.rel, after: after.rel },
      { keys: outs, reverse },
    );
    const fresh = planCreations(moves, reverse);
    const present = [0, 1, 2, 3].map((n) => moves.some((m) => m.phase === n));
    // the delay of a phase: one MOVE_MS for every earlier phase that has something in it
    const slotOf = (n: number): number => present.slice(0, n).filter(Boolean).length * MOVE_MS;
    const callEl = left ? null : callBoxEl();
    const callBox = left ? left.box : rectOf(callEl);
    const centre = (r: Rect): [number, number] => [r.x + r.w / 2, r.y + r.h / 2];
    for (const mv of moves) {
      const timing = { delay: slotOf(mv.phase) };
      if (mv.kind === 'leave') {
        // an output of the step being left that is gone in the earlier one: its picture shrinks into the call box
        const b = before.abs.get(mv.key);
        const ghost = left?.clones.get(mv.key);
        if (!b || !ghost || canvas.hidden) continue;
        const k = zoomOf(canvas);
        ghost.removeAttribute('data-card');
        ghost.hidden = false;
        ghost.setAttribute('aria-hidden', 'true');
        ghost.setAttribute('inert', '');
        ghost.style.pointerEvents = 'none';
        canvas.append(ghost);
        const [bx, by] = centre(b);
        const [tx, ty] = callBox ? centre(callBox) : [bx, by + 8];
        const undo = lift(ghost, b, k);
        const remove = (): void => {
          undo();
          ghost.remove();
        };
        restores.push(remove);
        if (typeof ghost.animate === 'function') {
          const anim = ghost.animate(
            [
              { opacity: 1, transform: 'none' },
              {
                opacity: 0,
                transform: `translate(${(tx - bx) / k}px, ${(ty - by) / k}px) scale(0.3)`,
              },
            ],
            {
              duration: MOVE_MS,
              easing: 'ease-in',
              fill: 'forwards',
              ...(timing.delay > 0 ? { delay: timing.delay } : {}),
            },
          );
          running.push(anim);
          anim.onfinish = remove;
        } else remove();
        continue;
      }
      const w = byKey.get(mv.key);
      if (!w) continue;
      if (mv.kind === 'move') {
        const b = before.abs.get(mv.key)!;
        const a = after.abs.get(mv.key)!;
        // viewport px -> the card's own (zoomed) units; a card that changes size (the stage zoom changed)
        // grows or shrinks along the way instead of popping
        const k = zoomOf(w);
        const sx = a.w > 0 ? b.w / a.w : 1;
        const sy = a.h > 0 ? b.h / a.h : 1;
        const scaled = Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005;
        const origin = scaled ? { transformOrigin: '0 0' } : {};
        play(
          w,
          [
            {
              transform: `translate(${mv.dx / k}px, ${mv.dy / k}px)${scaled ? ` scale(${sx}, ${sy})` : ''}`,
              ...origin,
            },
            { transform: 'none', ...origin },
          ],
          a,
          timing,
        );
      } else {
        const a = after.abs.get(mv.key);
        // an output (phase 3) emerges from the call box; any other card fades in from below
        let from = 'translateY(8px)';
        if (mv.phase === 3 && callBox && a) {
          const k = zoomOf(w);
          const [cx, cy] = centre(a);
          const [bx, by] = centre(callBox);
          from = `translate(${(bx - cx) / k}px, ${(by - cy) / k}px) scale(0.3)`;
        }
        const pop = fresh.has(mv.key);
        play(
          w,
          pop
            ? [
                { opacity: 0, transform: from, offset: 0 },
                { opacity: 1, transform: 'scale(1.06)', offset: 0.75 },
                { opacity: 1, transform: 'none', offset: 1 },
              ]
            : [
                { opacity: 0, transform: from },
                { opacity: 1, transform: 'none' },
              ],
          a,
          timing,
        );
        if (pop && typeof w.animate === 'function') {
          // a soft accent ring expands and fades once the card has landed (a box-shadow: it is not part of the
          // card's layout, and no state is left behind)
          // the ring follows the card's corner radius (its box's `rx`)
          const rx = Number.parseFloat(
            w.querySelector('rect.md-box[rx]')?.getAttribute('rx') ?? '',
          );
          const borderRadius = `${Number.isFinite(rx) ? rx * zoomOf(w) : 10}px`;
          running.push(
            w.animate(
              [
                {
                  borderRadius,
                  boxShadow: '0 0 0 0 color-mix(in srgb, var(--md-focus) 55%, transparent)',
                },
                {
                  borderRadius,
                  boxShadow: '0 0 0 9px color-mix(in srgb, var(--md-focus) 0%, transparent)',
                },
              ],
              {
                duration: RING_MS,
                easing: 'ease-out',
                delay: timing.delay + MOVE_MS,
                fill: 'backwards',
              },
            ),
          );
        }
      }
    }
    // the producing call box gives a short press as the outputs come out
    if (fresh.size > 0 && callEl && typeof callEl.animate === 'function') {
      // an SVG box scales about its own centre
      if (callEl instanceof SVGElement) {
        const box = callEl;
        const keepBox = box.style.transformBox;
        const keepOrigin = box.style.transformOrigin;
        box.style.transformBox = 'fill-box';
        box.style.transformOrigin = 'center';
        restores.push(() => {
          box.style.transformBox = keepBox;
          box.style.transformOrigin = keepOrigin;
          if (box.getAttribute('style') === '') box.removeAttribute('style');
        });
      }
      running.push(
        callEl.animate(
          [
            { transform: 'scale(1)' },
            { transform: 'scale(0.96)', offset: 0.4 },
            { transform: 'scale(1)' },
          ],
          { duration: PRESS_MS, easing: 'ease-out', delay: slotOf(3) },
        ),
      );
    }
    // the old wires fade out at the start (a ghost layer, so they are not hit-tested or read), the new wires and
    // values fade in once the cards have landed
    // a kept wire whose cards moved keeps its old drawing (opacity 1) until the cards have landed, then the new
    // drawing takes over with no dip; the new one is hidden meanwhile. One that did not move is left alone.
    const newById = new Map<string, Element[]>();
    for (const e of wiresSvg.querySelectorAll('[data-wid]')) {
      const id = e.getAttribute('data-wid') ?? '';
      newById.set(id, [...(newById.get(id) ?? []), e]);
    }
    const swapAt = slotOf(2);
    const drawing = (e: Element): string =>
      `${e.querySelector('path.md-wire')?.getAttribute('d') ?? ''}|${e.getAttribute('x') ?? ''}|${e.getAttribute('y') ?? ''}`;
    const steady = new Set<Element>(); // new drawings that must not fade in
    const oldKept: { e: Element; dx: number; dy: number; slide: boolean }[] = [];
    const nums = (d: string): number[] => (d.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    const shape = (d: string): string => d.replace(/-?\d*\.?\d+/g, '#');
    /** How the new drawing differs from the old: a pure shift (the held drawing can slide along) or a reshape. */
    const offset = (a: Element, b: Element): { dx: number; dy: number; slide: boolean } => {
      const da = a.querySelector('path.md-wire')?.getAttribute('d');
      const db = b.querySelector('path.md-wire')?.getAttribute('d');
      if (da == null || db == null) {
        const dx = Number(b.getAttribute('x')) - Number(a.getAttribute('x'));
        const dy = Number(b.getAttribute('y')) - Number(a.getAttribute('y'));
        return { dx, dy, slide: true };
      }
      const na = nums(da);
      const nb = nums(db);
      if (shape(da) !== shape(db) || na.length !== nb.length) return { dx: 0, dy: 0, slide: false };
      const dx = nb[0]! - na[0]!;
      const dy = nb[1]! - na[1]!;
      const same = na.every((v, i) => Math.abs(nb[i]! - v - (i % 2 === 0 ? dx : dy)) < 0.5);
      return { dx, dy, slide: same };
    };
    const oldGone: Element[] = [];
    for (const e of oldWires) {
      const id = e.getAttribute('data-wid') ?? '';
      const twin = keptIds.has(id)
        ? (newById.get(id) ?? []).find((n) => n.tagName === e.tagName && !steady.has(n))
        : undefined;
      if (!twin) {
        oldGone.push(e);
        continue;
      }
      steady.add(twin);
      if (swapAt > 0 && drawing(e) !== drawing(twin)) {
        oldKept.push({ e, ...offset(e, twin) });
        if (typeof twin.animate === 'function')
          running.push(
            twin.animate([{ opacity: 0 }, { opacity: 0 }], {
              duration: swapAt,
              easing: 'step-end',
            }),
          );
      }
    }
    if (oldKept.length > 0) {
      const hold = sv(doc, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' });
      const moveAt = slotOf(1);
      for (const { e, dx, dy, slide } of oldKept) {
        e.removeAttribute('data-wire');
        e.removeAttribute('data-wid');
        e.removeAttribute('data-edge');
        // a shifted wire slides with its cards (same timing as a card's move); a reshaped one is hidden while
        // they move and the new drawing shows at the swap
        const wrap = sv(doc, 'g');
        wrap.append(e);
        hold.append(wrap);
        if (typeof wrap.animate !== 'function') continue;
        if (slide) {
          if (moveAt < swapAt)
            running.push(
              wrap.animate(
                [
                  { transform: 'translate(0px, 0px)' },
                  { transform: `translate(${dx}px, ${dy}px)` },
                ],
                { duration: swapAt - moveAt, delay: moveAt, easing: 'ease-out', fill: 'both' },
              ),
            );
        } else if (moveAt < swapAt)
          running.push(
            wrap.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: swapAt - moveAt,
              delay: moveAt,
              easing: 'step-start',
              fill: 'both',
            }),
          );
      }
      wiresSvg.append(hold);
      const gone = (): void => hold.remove();
      restores.push(gone);
      if (typeof hold.animate === 'function') {
        const anim = hold.animate([{ opacity: 1 }, { opacity: 1 }], { duration: swapAt });
        running.push(anim);
        anim.onfinish = gone;
      } else gone();
    }
    if (oldGone.length > 0) {
      const ghost = sv(doc, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' });
      for (const e of oldGone) {
        e.removeAttribute('data-wid');
        e.removeAttribute('data-wire');
        e.removeAttribute('data-edge');
        ghost.append(e);
      }
      wiresSvg.append(ghost);
      const gone = (): void => ghost.remove();
      restores.push(gone);
      if (typeof ghost.animate === 'function') {
        const anim = ghost.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: FADE_MS,
          easing: 'ease-out',
          fill: 'forwards',
        });
        running.push(anim);
        anim.onfinish = gone;
      } else gone();
    }
    // forward: the input wires appear when phase 2 ends, the output wires and values when phase 3 ends (the
    // call's inputs, then its outputs); stepping back: everything when the last phase ends
    const inputAt = slotOf(3);
    const outputAt = reverse ? inputAt : slotOf(4);
    const cs = currentStage();
    const outEdges = new Set<string>();
    for (const p of cs?.participants ?? [])
      if ((p.role === 'output' || p.role === 'created') && p.edge) outEdges.add(p.edge);
    for (const v of cs?.values ?? []) if (v.role === 'output' && v.edge) outEdges.add(v.edge);
    const edgeOf = new Map((plan?.wires ?? []).map((w) => [`${w.from}>${w.to}`, w.edge]));
    const targetOf = new Map((plan?.wires ?? []).map((w) => [`${w.from}>${w.to}`, w.to]));
    const appear = [{ opacity: 0 }, { opacity: 1 }];
    for (const e of wiresSvg.querySelectorAll('[data-wire]')) {
      if (steady.has(e)) continue;
      const edge = edgeOf.get(e.getAttribute('data-wire') ?? '');
      const isOut = edge !== undefined && edge !== null && outEdges.has(edge);
      const path = e.querySelector('path.md-wire');
      // only a wire into a card the step created draws; one into an output that flew in from the shelf fades
      const toFresh = fresh.has(targetOf.get(e.getAttribute('data-wire') ?? '') ?? '');
      if (
        toFresh &&
        isOut &&
        path &&
        !e.classList.contains('md-owner-line') &&
        typeof path.animate === 'function'
      ) {
        // the output wire draws from the call to the new card as the card settles; the group (with its
        // arrowhead) shows only near the end of the draw
        path.setAttribute('pathLength', '1');
        const at = Math.max(0, outputAt - 120);
        const draw = path.animate(
          [
            { strokeDasharray: '1 1', strokeDashoffset: 1 },
            { strokeDasharray: '1 1', strokeDashoffset: 0 },
          ],
          { duration: DRAW_MS, easing: 'ease-out', delay: at, fill: 'backwards' },
        );
        running.push(draw);
        const settle = (): void => path.removeAttribute('pathLength');
        draw.onfinish = settle;
        restores.push(settle);
        play(e, [{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], null, {
          delay: at,
          duration: DRAW_MS,
        });
        continue;
      }
      play(e, appear, null, { delay: isOut ? outputAt : inputAt, duration: FADE_MS });
    }
    // the inline values sit in one block: with the outputs when the call has any, else with the inputs
    const valuesAt = (cs?.values ?? []).some((v) => v.role === 'output') ? outputAt : inputAt;
    // a card opened or folded redraws the same step: its values are not new
    if (!valuesEl.hidden && !same)
      play(valuesEl, appear, null, { delay: valuesAt, duration: FADE_MS });
  }

  // the card's own box: an instance card also holds its method boxes, which are separate `.md-node`s
  const focusOf = (wrap: HTMLElement): HTMLElement | null =>
    wrap.matches('.md-chipcard')
      ? wrap.querySelector<HTMLElement>(':scope > .md-chip-toggle')
      : wrap.dataset.node !== undefined && valueOf.has(wrap.dataset.node)
        ? wrap.querySelector<HTMLElement>('.md-vcard')
        : ([...wrap.querySelectorAll<HTMLElement>('.md-node')].find(
            (g) => g.getAttribute('data-node') === wrap.dataset.node,
          ) ?? null);
  const innerMethods = (wrap: HTMLElement): HTMLElement[] => {
    const own = wrap.dataset.node;
    return [...wrap.querySelectorAll<HTMLElement>('.md-node')].filter(
      (g) => g.getAttribute('data-node') !== own && !g.classList.contains('md-hidden'),
    );
  };
  /** What the arrow keys visit inside a card, in order: attribute rows, method boxes, the "more methods" button. */
  const innerItems = (wrap: HTMLElement): HTMLElement[] => {
    const box = focusOf(wrap);
    const rows = box
      ? [...box.querySelectorAll<HTMLElement>('[data-doc-attr]')].filter(
          (r) => !r.classList.contains('md-hidden'),
        )
      : [];
    const more = wrap.querySelector<HTMLElement>('.md-more:not(.md-hidden) .md-more-ctl');
    return [...rows, ...innerMethods(wrap), ...(more ? [more] : [])];
  };
  /** ArrowDown/Up walk the card's rows, methods and "more" button; Escape and I from inside. True if handled. */
  const innerKey = (k: KeyboardEvent, wrap: HTMLElement): boolean => {
    const box = focusOf(wrap);
    const t = k.target as HTMLElement;
    if (!box) return false;
    const items = innerItems(wrap);
    const cur = t === box ? -1 : items.indexOf(t);
    if (t !== box && cur < 0) return false; // somewhere else in the card (an open list): mount.ts handles it
    let to: HTMLElement | undefined;
    if (k.key === 'ArrowDown') to = items[Math.min(cur + 1, items.length - 1)];
    else if (k.key === 'ArrowUp') to = cur < 0 ? undefined : cur === 0 ? box : items[cur - 1];
    else if (k.key === 'Escape') to = cur >= 0 ? box : undefined;
    else if ((k.key === 'i' || k.key === 'I') && cur >= 0) {
      const node = t.closest('[data-node]')?.getAttribute('data-node');
      if (!node) return false;
      k.preventDefault();
      k.stopPropagation();
      opts.onSelectNode?.(node);
      return true;
    }
    if (!to) return false;
    k.preventDefault();
    k.stopPropagation();
    to.focus();
    return true;
  };

  /** The stage of the call whose participant a card shows (the current step's, for a single call). */
  function stageOf(it: PlanItem): StageModel | null {
    const c = it.call !== undefined ? lineNow?.calls[it.call] : undefined;
    return c ? c.stage : stageAt(model, log, current);
  }
  /** A call box's role: the line's current call, or an earlier call of the same line. */
  function boxSuffix(c: Card): string {
    const n = lineNow?.calls.length ?? 1;
    if (n < 2) return 'current line';
    const k = lineNow!.calls.findIndex((lc) => lc.stage.node === c.node);
    return k === n - 1 ? 'current call' : `earlier call ${k + 1} of ${n} on this line`;
  }
  /** A card's role on the stage; in a line of several calls also which call it belongs to (names must differ). */
  function suffixOf(it: PlanItem): string {
    const n = lineNow?.calls.length ?? 1;
    const base = roleSuffix(it.participant, stageOf(it));
    return n > 1 && it.call !== undefined ? `${base}, call ${it.call + 1} of ${n}` : base;
  }
  function roleSuffix(p: StageParticipant, stage: StageModel | null): string {
    const n = stage ? byId.get(stage.node) : undefined;
    const what =
      !n || n.kind === 'instance'
        ? null
        : n.kind === 'call'
          ? n.name
          : n.kind === 'import'
            ? `import ${n.name}`
            : n.kind === 'def'
              ? `${n.defKind === 'class' ? 'class' : 'def'} ${n.name}`
              : n.kind === 'expr' || n.kind === 'store'
                ? n.text
                : null;
    switch (p.role) {
      case 'input':
        return p.param ? `input to ${p.param}` : 'input';
      case 'owner':
        return what ? `owner of ${what}` : 'changed on this line';
      case 'callee':
        return what ? `the call of ${what}` : 'called on this line';
      case 'output':
        return what ? `output of ${what}` : 'output';
      case 'created':
        return what ? `created by ${what}` : 'created on this line';
    }
  }

  // Roving tabindex (one Tab stop for the shelf, one for the stage); arrows move between cards.
  const active: Record<'shelf' | 'stage', HTMLElement | null> = { shelf: null, stage: null };
  function members(region: 'shelf' | 'stage'): HTMLElement[] {
    const out: HTMLElement[] = [];
    const add = (w: HTMLElement | undefined): void => {
      const f = w && !w.hidden ? focusOf(w) : null;
      if (f) out.push(f);
    };
    if (region === 'shelf') {
      for (const slot of slots.values())
        if (!slot.el.hidden && slot.card.wrap.parentElement === slot.el) add(slot.card.wrap);
    } else if (plan) {
      const by = (r: (x: StageParticipant) => boolean): void => {
        for (const it of plan!.items)
          if (r(it.participant)) {
            add(it.participant.kind === 'chip' ? chipEls.get(it.key) : cards.get(it.key)?.wrap);
            // a temporary shown as a card has two stops: its control, then its box
            if (isOpen(it.participant)) add(chipBodies.get(it.key)?.el);
          }
      };
      by((p) => p.role === 'input');
      by((p) => p.role === 'owner' || p.role === 'callee');
      for (const bc of boxCards.keys()) add(bc.wrap);
      by((p) => p.role === 'output' || p.role === 'created');
    }
    return out;
  }
  function rove(): void {
    for (const c of cards.values()) focusOf(c.wrap)?.setAttribute('tabindex', '-1');
    for (const c of chipEls.values()) focusOf(c)?.setAttribute('tabindex', '-1');
    for (const b of chipBodies.values()) focusOf(b.el)?.setAttribute('tabindex', '-1');
    for (const region of ['shelf', 'stage'] as const) {
      const m = members(region);
      if (region === 'shelf')
        // two unnamed objects of one class would read the same: add the position
        m.forEach((f, k) =>
          f.setAttribute(
            'aria-label',
            `${f.getAttribute('aria-label') ?? ''}, ${k + 1} of ${m.length}`,
          ),
        );
      const keep = active[region];
      active[region] = keep && m.includes(keep) ? keep : (m[0] ?? null);
      active[region]?.setAttribute('tabindex', '0');
    }
  }
  const regionOf = (t: Element): 'shelf' | 'stage' | null =>
    t.closest('.md-shelf') ? 'shelf' : t.closest('.md-stage-canvas') ? 'stage' : null;
  const onFocusIn = (ev: Event): void => {
    const t = ev.target;
    if (!(t instanceof Element)) return;
    const region = regionOf(t);
    const card = t.closest('.md-card, .md-chip-body, .md-chipcard');
    if (!region || !card) return;
    const f = focusOf(card as HTMLElement);
    if (!f || f === active[region]) return;
    active[region]?.setAttribute('tabindex', '-1');
    active[region] = f;
    f.setAttribute('tabindex', '0');
  };
  const onKey = (ev: Event): void => {
    const k = ev as KeyboardEvent;
    if (k.ctrlKey || k.metaKey || k.altKey || k.shiftKey || !(k.target instanceof Element)) return;
    const region = regionOf(k.target);
    if (!region) return;
    const own = k.target.closest('.md-card, .md-chip-body');
    if (own instanceof HTMLElement && innerKey(k, own)) return;
    const m = members(region);
    const at = m.indexOf(k.target as HTMLElement);
    if (at < 0) return; // inside a card: its own arrow keys and Escape (mount.ts)
    let to: HTMLElement | undefined;
    if (k.key === 'i' || k.key === 'I') {
      const node = (k.target as Element).closest('[data-node]')?.getAttribute('data-node');
      if (!node || valueOf.has(node)) return; // a value card has no attribute panel
      k.preventDefault();
      k.stopPropagation();
      opts.onSelectNode?.(node);
      return;
    }
    if (k.key === 'ArrowRight') to = m[Math.min(at + 1, m.length - 1)];
    else if (k.key === 'ArrowLeft') to = m[Math.max(at - 1, 0)];
    else if (k.key === 'Home') to = m[0];
    else if (k.key === 'End') to = m[m.length - 1];
    else if (k.key === 'Enter') {
      // dive into the card's rows; Escape comes back to the card
      to = k.target.querySelector<HTMLElement>('[data-doc-attr]:not(.md-hidden)') ?? undefined;
      if (!to) return;
    } else return;
    k.preventDefault();
    k.stopPropagation();
    to?.focus();
  };
  root.addEventListener('focusin', onFocusIn);
  root.addEventListener('keydown', onKey, true);
  // the control is a button: a click, Enter and Space all arrive here
  const onToggle = (ev: Event): void => {
    const t = ev.target instanceof Element ? ev.target.closest('.md-chip-toggle') : null;
    if (!(t instanceof HTMLElement)) return;
    t.focus({ preventScroll: true }); // Safari does not focus a clicked button
    const node = t.dataset.chip!;
    const key = t.parentElement!.dataset.card!;
    if (opts.onToggleChip) return opts.onToggleChip(node, key);
    const next = new Set(openChips);
    if (!next.delete(node)) next.add(node);
    controller.setOpen(next, { animate: true });
  };
  root.addEventListener('click', onToggle);

  function place(wrap: HTMLElement, r: Rect, padded: boolean): void {
    const l = padded ? CARD_PAD.l : 0;
    const t = padded ? CARD_PAD.t : 0;
    wrap.style.position = 'absolute';
    wrap.style.left = `${r.x - l}px`;
    wrap.style.top = `${r.y - t}px`;
    // a chip is drawn as wide as its plan rect, so the wires that end at it touch it
    if (!padded) {
      wrap.style.width = `${r.w}px`;
      wrap.style.height = `${r.h}px`;
    }
  }

  function drawWires(): void {
    wiresSvg.replaceChildren();
    wireKeys = new Set();
    drawnWires = plan?.wires ?? [];
    drawnScope = wireScope();
    if (!plan) return;
    wiresSvg.setAttribute('width', String(plan.width));
    wiresSvg.setAttribute('height', String(plan.height));
    wiresSvg.setAttribute('viewBox', `0 0 ${plan.width} ${plan.height}`);
    canvas.style.width = `${plan.width}px`;
    canvas.style.height = `${plan.height}px`;
    const defs = sv(doc, 'defs');
    const marker = sv(doc, 'marker', {
      id: markerId,
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 8,
      markerHeight: 8,
      orient: 'auto',
      markerUnits: 'userSpaceOnUse',
    });
    marker.append(sv(doc, 'path', { d: 'M0 1L10 5L0 9z' }, 'md-arrow'));
    defs.append(marker);
    wiresSvg.append(defs);
    for (const w of plan.wires) {
      // an owner line has no graph edge and no arrow; a wire to a value card without an edge is still a wire
      // svl-waq: the wires of earlier calls of the line are quieter
      const cur = plan.calls?.find((c) => c.current)?.call;
      const past = w.call !== undefined && cur !== undefined && w.call < cur;
      const g = sv(
        doc,
        'g',
        {},
        `md-edge${w.edge === null && !w.arrow ? ' md-owner-line' : ''}${past ? ' md-past-wire' : ''}`,
      );
      if (w.edge !== null) g.dataset.edge = w.edge;
      const wk = `${w.from}>${w.to}`;
      g.dataset.wire = wk;
      g.dataset.wid = wireId(w, drawnScope);
      wireKeys.add(wk);
      g.append(
        sv(
          doc,
          'path',
          {
            d: roundedPath(w.points),
            ...(w.arrow ? { 'marker-end': `url(#${markerId})` } : {}),
          },
          'md-wire',
        ),
      );
      wiresSvg.append(g);
      if (w.label && (w.label.type || w.label.name)) {
        const t = sv(
          doc,
          'text',
          { x: w.label.x, y: w.label.y, 'text-anchor': w.label.anchor },
          'md-halo',
        );
        if (w.label.type) t.append(sv(doc, 'tspan', {}, 'md-wtype', w.label.type));
        if (w.label.name)
          t.append(sv(doc, 'tspan', { dx: w.label.type ? 4 : 0 }, 'md-wname', w.label.name));
        t.dataset.wire = wk;
        t.dataset.wid = wireId(w, drawnScope);
        wiresSvg.append(t);
      }
    }
  }

  /** The call's name beside a callee card (`read_csv` beside `pd (pandas)`); the card's own name says the same. */
  function drawLabels(): void {
    for (const e of canvas.querySelectorAll('.md-call-label')) e.remove();
    for (const l of plan?.callLabels ?? []) {
      const e = el(doc, 'div', 'md-call-label', `.${l.text}()`);
      e.setAttribute('aria-hidden', 'true');
      e.style.left = `${l.x}px`;
      e.style.top = `${l.y}px`;
      canvas.append(e);
    }
  }

  function drawValues(stage: StageModel | null): void {
    valuesEl.replaceChildren();
    const blocks = plan?.valuesAll ?? (plan?.values ? [plan.values] : []);
    valuesEl.hidden = !(blocks.length > 0 && stage);
    for (const b of blocks) {
      const blk = el(doc, 'div', 'md-stage-values-block');
      blk.setAttribute('role', 'list');
      blk.setAttribute(
        'aria-label',
        b.call !== undefined && lineNow && lineNow.calls.length > 1
          ? `Values, call ${b.call + 1} of ${lineNow.calls.length}`
          : 'Values',
      );
      blk.style.left = `${b.x}px`;
      blk.style.top = `${b.y}px`;
      blk.style.width = `${b.w}px`;
      b.cards.forEach((rows, k) => {
        const full = b.lines[k]!;
        const card = el(doc, 'div', 'md-stage-value');
        for (const r of rows) card.append(el(doc, 'div', 'md-stage-value-row', r));
        card.title = full;
        card.setAttribute('role', 'listitem');
        card.setAttribute('aria-label', full); // equal to the title: read once
        blk.append(card);
      });
      valuesEl.append(blk);
    }
  }

  function notes(stage: StageModel | null): void {
    stageNotes.replaceChildren();
    if (!stage) return;
    if (stage.line !== null)
      stageNotes.append(el(doc, 'span', 'md-stage-line', `Line ${stage.line}`));
    if (stage.failed && stage.participants.some((p) => p.changed))
      stageNotes.append(el(doc, 'span', 'md-stage-note', '⚠ changed before it failed'));
    if (stage.dropped > 0)
      stageNotes.append(
        el(
          doc,
          'span',
          'md-stage-note',
          `${stage.dropped} ${stage.dropped === 1 ? 'object' : 'objects'} not shown`,
        ),
      );
  }

  const layoutRect = (e: HTMLElement, base: HTMLElement): Rect => {
    const origin = (n: HTMLElement | null): { x: number; y: number } => {
      let x = 0;
      let y = 0;
      for (let c: HTMLElement | null = n; c; c = c.offsetParent as HTMLElement | null) {
        x += c.offsetLeft;
        y += c.offsetTop;
      }
      return { x, y };
    };
    const a = origin(e);
    const b = origin(base);
    return { x: a.x - b.x, y: a.y - b.y, w: e.offsetWidth, h: e.offsetHeight };
  };
  const relTo = (r: DOMRect, base: DOMRect): Rect => ({
    x: r.left - base.left,
    y: r.top - base.top,
    w: r.width,
    h: r.height,
  });

  const controller: TwoPaneController = {
    setStep,
    finish: finishAnimations,
    setOpen(next, sopts) {
      openChips = new Set(next);
      setStep(current, sopts);
    },
    hover(node) {
      hovered = node;
      applyHover();
    },
    get step() {
      return current;
    },
    get plan() {
      return plan;
    },
    shelfEl: shelf,
    stageEl: canvas,
    card(key) {
      return cards.get(key)?.wrap ?? chipEls.get(key) ?? null;
    },
    cards() {
      const base = host.getBoundingClientRect();
      const canvasAt = canvas.getBoundingClientRect();
      const out: CardInfo[] = [];
      for (const c of cards.values()) {
        const entry = slots.get(c.node);
        const st = onStage.get(c.key);
        const boxRect = boxCards.get(c);
        const isBox = boxRect !== undefined && !st;
        const where: CardInfo['where'] =
          c.wrap.closest('[hidden]') || !c.wrap.isConnected
            ? 'hidden'
            : c.wrap.parentElement === canvas
              ? 'stage'
              : 'shelf';
        let shelfRect: Rect | null = null;
        if (entry && !entry.el.hidden) {
          const ref = entry.el.firstElementChild;
          const target = entry.ph.hidden ? (ref ?? entry.el) : entry.ph;
          // a card mid-animation is transformed: measure its layout box, not where it is drawn
          shelfRect =
            running.length > 0 && target instanceof HTMLElement
              ? layoutRect(target, host)
              : relTo(target.getBoundingClientRect(), base);
        }
        let stageRect: Rect | null = null;
        const r = st ? st.item.rect : isBox ? boxRect : null;
        const k = zoomOf(canvas); // the plan is in the canvas's own units
        if (r && where === 'stage')
          stageRect = {
            x: canvasAt.left - base.left + (r.x - CARD_PAD.l) * k,
            y: canvasAt.top - base.top + (r.y - CARD_PAD.t) * k,
            w: (r.w + CARD_PAD.l + CARD_PAD.r) * k,
            h: (r.h + CARD_PAD.t + CARD_PAD.b) * k,
          };
        out.push({
          key: c.key,
          node: c.node,
          object: c.object,
          where,
          shelf: shelfRect,
          stage: stageRect,
        });
      }
      return out;
    },
    destroy() {
      destroyed = true;
      finishAnimations();
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('keydown', onKey, true);
      root.removeEventListener('click', onToggle);
      for (const c of cards.values()) c.ctl?.destroy();
      for (const b of chipBodies.values()) b.ctl.destroy();
      cards.clear();
      root.remove();
    },
  };
  setStep(0);
  return controller;
}

function slotLabel(n: GNode): string {
  if (n.kind === 'instance') return n.varName ? `${n.varName}: ${n.className}` : n.className;
  if (n.kind === 'import') return `import ${n.name}`;
  if (n.kind === 'def') return `${n.defKind === 'class' ? 'class' : 'def'} ${n.name}`;
  return n.id;
}

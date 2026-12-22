// Legend: explains shapes and colours (SPEC "Accessibility": every distinction also by shape, icon or text).
// Swatches reuse the diagram's own classes inside a wrapper group, so they follow the theme and its states.
import { moduleKey, moduleText, moduleTitle, shortText } from './modules';
import { SVG_NS } from './svg';

type Mk = (
  tag: string,
  attrs: Record<string, string | number>,
  cls?: string,
  text?: string,
) => SVGElement;

export interface LegendItem {
  /** Stable key, so later beads can add or look up an entry. */
  id: string;
  /** What the renderer draws that this entry explains: a node kind (`call`, `instance`, `expr`, `store`, `source`), `edge`, or a style name. */
  covers: string[];
  label: string;
  /** `basic` entries show at first; `more` entries sit behind the "More" expander (svl-1x4). */
  level: 'basic' | 'more';
  /** Classes of the wrapper `<g>`: e.g. `md-node md-call md-error` styles the swatch like an error box. */
  cls: string;
  draw: (mk: Mk) => SVGElement[];
}

const W = 44;
const H = 24;
const box = (mk: Mk, extra: Record<string, string | number> = {}): SVGElement =>
  mk('rect', { x: 3, y: 4, width: 38, height: 16, rx: 5, ...extra }, 'md-box');
const wire = (mk: Mk, dashed: boolean): SVGElement =>
  mk(
    'path',
    { d: 'M3 12H40', 'marker-end': 'url(#md-arrow-legend-0)' },
    dashed ? 'md-wire md-dashed' : 'md-wire',
  );

export const LEGEND_ITEMS: LegendItem[] = [
  {
    id: 'instance',
    covers: ['instance'],
    label: 'Class instance: its name and attributes, with its methods inside',
    level: 'basic',
    cls: 'md-node md-instance',
    draw: (mk) => [
      mk('rect', { x: 3, y: 2, width: 38, height: 20, rx: 6 }, 'md-inst-box'),
      mk('rect', { x: 6, y: 4, width: 32, height: 7, rx: 3.5 }, 'md-pill'),
    ],
  },
  {
    id: 'call',
    covers: ['call', 'store'],
    label: 'Function or method call: inputs above, outputs below',
    level: 'basic',
    cls: 'md-node md-call',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'import',
    covers: ['import'],
    label: 'Import: a name an import statement placed on the board, with its module',
    level: 'more',
    cls: 'md-node md-import',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'def',
    covers: ['def'],
    label: 'Function or class you defined: `def f` or `class C`, then its signature',
    level: 'more',
    cls: 'md-node md-def',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'wire',
    covers: ['edge'],
    label: 'Wire: a value, labelled with its type and shape, then its name',
    level: 'more',
    cls: 'md-edge',
    draw: (mk) => [wire(mk, false)],
  },
  {
    id: 'dashed-wire',
    covers: ['edge-dashed'],
    label: 'Dashed wire: a value computed by an expression',
    level: 'more',
    cls: 'md-edge',
    draw: (mk) => [wire(mk, true)],
  },
  {
    id: 'expr',
    covers: ['expr'],
    label: 'Expression: italic text, no box',
    level: 'more',
    cls: 'md-node md-expr',
    draw: (mk) => [mk('text', { x: 22, y: 16 }, 'md-expr-text', 'a + b')],
  },
  {
    id: 'source',
    covers: ['source'],
    label: 'Value: data that came from outside the traced calls, as plain text',
    level: 'more',
    cls: 'md-node md-source',
    draw: (mk) => [mk('text', { x: 22, y: 16 }, 'md-source-text', 'X')],
  },
  {
    id: 'port',
    covers: ['port'],
    label: 'Port: a dot where a wire enters or leaves, with its type and name',
    level: 'more',
    cls: 'md-node md-call',
    draw: (mk) => [
      box(mk),
      mk('circle', { cx: 22, cy: 4, r: 3 }, 'md-port'),
      mk('circle', { cx: 22, cy: 20, r: 3 }, 'md-port'),
    ],
  },
  {
    id: 'const-port',
    covers: ['const-port'],
    label: 'Constant input: the literal value written above the box, no wire',
    level: 'more',
    cls: 'md-node md-call',
    draw: (mk) => [box(mk, { y: 8, height: 14 }), mk('text', { x: 22, y: 7 }, 'md-pconst', '0.5')],
  },
  {
    id: 'type',
    covers: ['type'],
    label: 'Type: written after a colon, as in a Python annotation',
    level: 'more',
    cls: 'md-node md-call',
    draw: (mk) => [mk('text', { x: 22, y: 16 }, 'md-ptype', ': int')],
  },
  {
    id: 'current',
    covers: ['current'],
    label: 'Current step: thick outline',
    level: 'more',
    cls: 'md-node md-call md-current',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'error',
    covers: ['error', 'handled'],
    label: '⚠ Error: red outline, message under the box (also for an error the program caught)',
    level: 'more',
    cls: 'md-node md-call md-error',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'stopped',
    covers: ['stopped'],
    label: '⏹ stopped here: dashed outline, the run was stopped',
    level: 'more',
    cls: 'md-node md-call md-stopped',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'changed-attr',
    covers: ['changed'],
    label: '● Changed attribute: bold, set by the current call',
    level: 'more',
    cls: 'md-attr md-changed',
    draw: (mk) => [
      mk('text', { x: 4, y: 16 }, 'md-bullet', '●'),
      mk('text', { x: 16, y: 16 }, 'md-aname', 'w_'),
    ],
  },
  {
    id: 'uncalled',
    covers: ['uncalled'],
    label: 'not called yet: small text under the name of a method the program has not called yet',
    level: 'more',
    cls: 'md-node md-call md-uncalled',
    draw: (mk) => [
      box(mk),
      mk('rect', { x: 12, y: 13, width: 20, height: 3, rx: 1.5 }, 'md-uncalled-bar'),
    ],
  },
  {
    id: 'more-methods',
    covers: ['more-methods'],
    label: '▸ more methods (N): click or press Enter to list the other methods of the class',
    level: 'more',
    cls: 'md-more',
    draw: (mk) => [
      mk('rect', { x: 3, y: 4, width: 38, height: 16, rx: 5 }, 'md-more-bg'),
      mk('text', { x: 7, y: 16 }, 'md-more-text', '▸ more'),
    ],
  },
  {
    id: 'unused-port',
    covers: ['unused-port'],
    label: 'Faint port: an input or output this call did not use',
    level: 'more',
    cls: 'md-node md-call',
    draw: (mk) => [
      box(mk),
      mk('circle', { cx: 12, cy: 4, r: 3 }, 'md-port'),
      mk('circle', { cx: 32, cy: 4, r: 3, opacity: 0.4 }, 'md-port'),
    ],
  },
  {
    id: 'faint-wire',
    covers: ['edge-inactive'],
    label: 'Faint wire: used by an earlier call of the same box, not by the current one',
    level: 'more',
    cls: 'md-edge md-inactive',
    draw: (mk) => [wire(mk, false)],
  },
  {
    id: 'data-row',
    covers: ['data-row'],
    label: 'Data box row: shape, dtype or columns of a table, array or series',
    level: 'more',
    cls: 'md-attr md-data',
    draw: (mk) => [mk('text', { x: 3, y: 16 }, 'md-aname', 'shape')],
  },
  {
    id: 'badge',
    covers: ['badge'],
    label: '×3 or 2 of 3: a box that ran several times, as in a loop',
    level: 'more',
    cls: 'md-badge',
    draw: (mk) => [
      mk('rect', { x: 3, y: 4, width: 38, height: 16, rx: 8 }, 'md-badge-bg'),
      mk('text', { x: 22, y: 16 }, 'md-badge-text', '×3'),
    ],
  },
];

const fromFull = (id: string): LegendItem => LEGEND_ITEMS.find((i) => i.id === id)!;

/**
 * The legend of the two-pane view (svl-sft): only what that view draws, in words for beginners. Add an entry
 * here for each new thing the view draws.
 */
export const TWO_PANE_LEGEND_ITEMS: LegendItem[] = [
  {
    id: 'object',
    covers: ['instance'],
    label: 'Object: a thing your code made and kept',
    level: 'basic',
    cls: 'md-node md-instance',
    draw: fromFull('instance').draw,
  },
  {
    id: 'call',
    covers: ['call'],
    label: 'Call: a function or method the line runs',
    level: 'basic',
    cls: 'md-node md-call',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'import',
    covers: ['import', 'def'],
    label: 'Under Objects: a module or function, not a call',
    level: 'basic',
    cls: 'md-node md-import',
    draw: (mk) => [box(mk, { rx: 8 })],
  },
  {
    id: 'expr',
    covers: ['expr'],
    label: 'Italic: a value worked out, like df["a"]',
    level: 'basic',
    cls: 'md-node md-expr',
    draw: fromFull('expr').draw,
  },
  {
    id: 'changed-attr',
    covers: ['changed'],
    label: '● bold: an attribute this call changed',
    level: 'basic',
    cls: 'md-attr md-changed',
    draw: fromFull('changed-attr').draw,
  },
  {
    id: 'current',
    covers: ['current'],
    label: 'Thick outline: the call running now',
    level: 'basic',
    cls: 'md-node md-call md-current',
    draw: (mk) => [box(mk)],
  },
  {
    id: 'cursor',
    covers: ['cursor'],
    label: 'Dotted ring: the call under your cursor',
    level: 'basic',
    cls: 'md-node md-call',
    draw: (mk) => [
      box(mk, { x: 6, y: 6, width: 32, height: 12 }),
      mk('rect', { x: 2, y: 2, width: 40, height: 20, rx: 7 }, 'md-cursor-ring'),
    ],
  },
  {
    id: 'in-use',
    covers: ['placeholder'],
    label: 'Dashed empty outline: object used by this line',
    level: 'basic',
    cls: 'md-node',
    draw: (mk) => [
      mk('rect', { x: 3, y: 4, width: 38, height: 16, rx: 8 }, 'md-legend-placeholder'),
    ],
  },
  {
    id: 'temporary',
    covers: ['chip'],
    label: 'temporary: a value that was never named (+ shows its card)',
    level: 'basic',
    cls: 'md-chip',
    draw: (mk) => [mk('rect', { x: 3, y: 4, width: 38, height: 16, rx: 8 }, 'md-chip-bg')],
  },
  {
    id: 'argument',
    covers: ['value'],
    label: 'in, out: a plain value given or returned',
    level: 'basic',
    cls: 'md-node',
    draw: (mk) => [
      mk('rect', { x: 1, y: 3, width: 42, height: 18, rx: 6 }, 'md-legend-value'),
      mk('text', { x: 3, y: 16 }, '', 'in k=3'),
    ],
  },
  {
    id: 'wire',
    covers: ['edge'],
    label: 'Arrow: a value going into or out of a call',
    level: 'basic',
    cls: 'md-edge',
    draw: (mk) => [wire(mk, false)],
  },
  {
    id: 'owner',
    covers: ['owner-line'],
    label: 'owner line: whose method is being called',
    level: 'basic',
    cls: 'md-edge',
    draw: (mk) => [mk('path', { d: 'M3 12H40', 'stroke-dasharray': '2 4' }, 'md-wire')],
  },
  { ...fromFull('error'), label: '⚠ Red outline: an error', level: 'basic' },
];

/** A collapsible legend. Place it anywhere; it needs `theme.css`. */
export function createLegend(doc: Document = document, open = false): HTMLElement {
  const root = doc.createElement('details');
  root.className = 'md-legend';
  root.open = open;
  const summary = doc.createElement('summary');
  summary.textContent = 'Legend';
  root.append(summary, createLegendList(doc));
  return root;
}

/**
 * The legend body (no toggle), for hosts that bring their own button: a list of the `basic` entries (a class
 * instance, a function or method call) and under it a "More" expander with the rest (svl-1x4).
 */
export function createLegendList(
  doc: Document = document,
  items: readonly LegendItem[] = LEGEND_ITEMS,
): HTMLElement {
  const root = doc.createElement('div');
  root.className = 'md-legend-body';
  const basic = doc.createElement('ul');
  const more = doc.createElement('ul');
  const mk: Mk = (tag, attrs, cls, text) => {
    const el = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (cls) el.setAttribute('class', cls);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  for (const [k, item] of items.entries()) {
    const li = doc.createElement('li');
    const svg = mk(
      'svg',
      { width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' },
      'md-diagram',
    );
    // each swatch carries its own arrow marker: a marker inside a closed <details> would not render
    const id = `md-arrow-legend-${k}`;
    const marker = mk('marker', {
      id,
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 8,
      markerHeight: 8,
      orient: 'auto',
      markerUnits: 'userSpaceOnUse',
    });
    marker.append(mk('path', { d: 'M0 1L10 5L0 9z' }, 'md-arrow'));
    const defs = mk('defs', {});
    defs.append(marker);
    svg.append(defs);
    const g = mk('g', {}, item.cls);
    g.append(...item.draw(mk));
    for (const w of g.querySelectorAll('[marker-end]')) w.setAttribute('marker-end', `url(#${id})`);
    svg.append(g);
    const span = doc.createElement('span');
    span.textContent = item.label;
    li.append(svg, span);
    (item.level === 'basic' ? basic : more).append(li);
  }
  const details = doc.createElement('details');
  details.className = 'md-legend-more';
  const summary = doc.createElement('summary');
  summary.textContent = 'More';
  details.append(summary, more);
  root.append(basic);
  if (more.childElementCount > 0) root.append(details);
  return root;
}

/** svl-17h: one compact row, a sample of each module tag the run uses. */
export function createModuleLegend(doc: Document, packages: readonly string[]): HTMLElement {
  const root = doc.createElement('div');
  root.className = 'md-legend-modules';
  const title = doc.createElement('span');
  title.textContent = 'Tag on a card: its module (short name)';
  const list = doc.createElement('ul');
  list.setAttribute('aria-label', 'Module colours');
  for (const pkg of packages) {
    const li = doc.createElement('li');
    li.className = `md-mod-${moduleKey(pkg)}`;
    // the tag says the short name where the full one does not fit its card
    const [full, short] = [moduleText(pkg), shortText(pkg)];
    li.textContent = full === short ? full : `${full} (${short})`;
    li.title = moduleTitle(pkg);
    list.append(li);
  }
  root.append(title, list);
  return root;
}

// svl-17h: which package a box belongs to, and the small name tag that says so. The tag adds a second cue
// (a colour and the name in text) on top of the card: orange still means a call, blue an object.
// A call belongs to the callee's module, an object to its CLASS's module (never to the function that made
// it). When the log does not say, there is no tag: never a guess.
import type { EventLog, GraphModel, InstanceNode } from '@machines/log';

export const MAIN = '__main__';

/** `sklearn.linear_model` -> `sklearn`. */
export const packageOf = (module: string): string => module.split('.')[0]!;

/** Value summaries of library data carry a short type name (python/machines/values.py), not a class. */
const DATA_TYPES: Record<string, string> = {
  array: 'numpy',
  DF: 'pandas',
  Series: 'pandas',
  sparse: 'scipy',
};

/** The package of an object's class, or null when nothing in the log says it. */
export function classPackage(
  model: GraphModel,
  log: EventLog | undefined,
  inst: InstanceNode,
): string | null {
  const data = DATA_TYPES[inst.className];
  // a student class of the same name is a "machine"; library data never is
  if (data !== undefined && log && !inst.versions.some((v) => log.values[v.token]?.machine))
    return data;
  const by = model.nodes.find((n) => n.id === inst.createdBy);
  if (by?.kind === 'call' && by.name === inst.className && !by.student && by.module)
    return packageOf(by.module);
  // the methods called on it: their module is the class's, except for a student class that inherits one
  const mods = new Set<string>();
  for (const n of model.nodes)
    if (n.kind === 'call' && n.parent === inst.id && n.module) mods.add(packageOf(n.module));
  if (mods.has(MAIN)) return MAIN;
  const studentClass = model.nodes.some(
    (n) => n.kind === 'def' && n.defKind === 'class' && n.name === inst.className,
  );
  return !studentClass && mods.size === 1 ? [...mods][0]! : null;
}

/** Node id -> package, for every box whose package is certain. */
export function nodePackages(model: GraphModel, log?: EventLog): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of model.nodes) {
    let pkg: string | null = null;
    if (n.kind === 'call') pkg = n.module ? packageOf(n.module) : null;
    else if (n.kind === 'import') pkg = packageOf(n.source ?? n.name);
    else if (n.kind === 'def') pkg = MAIN;
    else if (n.kind === 'instance') pkg = classPackage(model, log, n);
    if (pkg) out.set(n.id, pkg);
  }
  return out;
}

/** Packages with a colour of their own, in the legend's order. */
const KNOWN = ['sklearn', 'pandas', 'numpy', 'matplotlib', 'scipy', MAIN, 'builtins'];
/** Colours for every other package (`--md-mod-other0` ... in theme.css). */
export const FALLBACK_COLOURS = 4;

/** The suffix of the package's CSS class and variable. The same name gives the same colour in every run. */
export function moduleKey(pkg: string): string {
  if (pkg === MAIN) return 'student';
  if (KNOWN.includes(pkg)) return pkg;
  let h = 0;
  for (let k = 0; k < pkg.length; k++) h = (h * 31 + pkg.charCodeAt(k)) >>> 0;
  return `other${h % FALLBACK_COLOURS}`;
}

const TEXT: Record<string, string> = { [MAIN]: 'your code', builtins: 'built-in' };
const SHORT: Record<string, string> = {
  sklearn: 'sk',
  pandas: 'pd',
  numpy: 'np',
  matplotlib: 'plt',
  scipy: 'sp',
  [MAIN]: 'you',
  builtins: 'py',
};
/** What the tag says. */
export const moduleText = (pkg: string): string => TEXT[pkg] ?? pkg;

/** For tooltips and accessible names. */
export function moduleTitle(pkg: string): string {
  if (pkg === MAIN) return 'your own code';
  if (pkg === 'builtins') return 'built into Python';
  return `module ${pkg}`;
}

/** Distinct packages of a run in a fixed order: the known ones, then the others by name. */
export function modulesIn(model: GraphModel, log?: EventLog): string[] {
  const all = new Set(nodePackages(model, log).values());
  return [...KNOWN.filter((k) => all.has(k)), ...[...all].filter((p) => !KNOWN.includes(p)).sort()];
}

const CHAR_W = 6.1; // 10px bold mono
export const TAG_H = 12;
const tagWidth = (text: string): number => Math.ceil(text.length * CHAR_W) + 8;

/**
 * Where the tag sits on a box's top edge: clear of the arrowheads that end there (`arrows`, from the box's
 * left), of the "?" button on the left corner and, with `badge`, of the ×n badge on the right. The full name
 * where it fits, else a short one.
 */
export function placeTag(
  boxW: number,
  arrows: readonly number[],
  badge: boolean,
  pkg: string,
): { x: number; w: number; text: string } {
  const gaps: [number, number][] = [];
  let from = 12;
  const end = boxW - (badge ? 32 : 4);
  for (const a of [...arrows].sort((p, q) => p - q)) {
    gaps.push([from, Math.min(a - 7, end)]);
    from = Math.max(from, a + 7);
  }
  gaps.push([from, end]);
  const full = moduleText(pkg);
  const short = SHORT[pkg] ?? full.slice(0, 4);
  for (const text of [full, short]) {
    const w = tagWidth(text);
    const gap = gaps.find(([a, b]) => b - a >= w);
    if (gap) return { x: gap[0], w, text };
  }
  return { x: 12, w: tagWidth(short), text: short };
}

/**
 * A temporary's chip has no room for a tag: an edge in the module's colour and a tooltip. Only data types
 * say their module (`DF`, `array`...); any other temporary stays neutral.
 */
export function tagChip(
  el: HTMLElement,
  p: { token: string | null; chip?: { type: string } },
  log: EventLog,
): void {
  const pkg = p.chip && DATA_TYPES[p.chip.type];
  if (!pkg || (p.token !== null && log.values[p.token]?.machine)) return;
  el.classList.add('md-mod-chip', `md-mod-${moduleKey(pkg)}`);
  el.title = moduleTitle(pkg);
  el.setAttribute('aria-label', `${el.getAttribute('aria-label') ?? ''}, ${moduleTitle(pkg)}`);
}

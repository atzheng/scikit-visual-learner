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

/**
 * The package of an object's class, or null when the log does not show it: no tag rather than a wrong one.
 * The class's module as the recorder read it (`ValueSummary.module`, svl-8pm) decides. Without it (older
 * logs, or a module the recorder could not confirm) only what the boxes show for certain counts:
 * a "machine" (an estimator, or an instance of a student class) may be a student subclass of a library
 * class, and the module of an inherited method is the library's, so only its constructor, or a method the
 * student wrote, counts for it.
 */
export function classPackage(
  model: GraphModel,
  log: EventLog | undefined,
  inst: InstanceNode,
): string | null {
  const recorded = new Set(inst.versions.map((v) => log?.values[v.token]?.module));
  if (!recorded.has(undefined) && recorded.size > 0) {
    // two classes (`__class__` was assigned): no single answer
    return recorded.size === 1 ? packageOf([...recorded][0]!) : null;
  }
  // with no log, nothing says the object is not a machine
  const machine = !log || inst.versions.some((v) => log.values[v.token]?.machine);
  const data = DATA_TYPES[inst.className];
  if (data !== undefined && !machine) return data;
  const by = model.nodes.find((n) => n.id === inst.createdBy);
  if (by?.kind === 'call' && !by.student && by.module) {
    if (by.name === inst.className) return packageOf(by.module);
    // a student's subclass of a data type: the summary says `DF`, the constructor the student's own name
    if (data !== undefined && by.module === MAIN) return MAIN;
  }
  const mods = new Set<string>();
  for (const n of model.nodes)
    if (n.kind === 'call' && n.parent === inst.id && n.module) mods.add(packageOf(n.module));
  if (mods.has(MAIN)) return MAIN;
  return !machine && mods.size === 1 ? [...mods][0]! : null;
}

/** Node id -> package, for every box whose package is certain. */
export function nodePackages(model: GraphModel, log?: EventLog): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of model.nodes) {
    let pkg: string | null = null;
    if (n.kind === 'call') pkg = n.module ? packageOf(n.module) : null;
    else if (n.kind === 'import') pkg = packageOf(n.source ?? n.name);
    else if (n.kind === 'def') pkg = MAIN;
    else if (n.kind === 'instance') {
      pkg = classPackage(model, log, n);
      // a list or dict needs no tag: the card already says what it is, and is hardly larger than the tag
      if (pkg === 'builtins') pkg = null;
    }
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
/** What the tag says, and what it says where that does not fit. */
export const moduleText = (pkg: string): string => TEXT[pkg] ?? pkg;
export const shortText = (pkg: string): string => SHORT[pkg] ?? moduleText(pkg).slice(0, 4);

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
export const TAG_H = 11;
/** The tag starts this far above the box: below an argument card, which sits 6 px or more over a box. */
export const TAG_RISE = 5;
const TAG_X = 12; // clear of the "?" button on the corner
const tagWidth = (text: string): number => Math.ceil(text.length * CHAR_W) + 8;

/**
 * Where the tag sits on a box's top edge: top left, with the full name, or the short one when the full name
 * does not fit the box. `arrows` (from the box's left) are where wires enter the top edge: only then it moves.
 */
export function placeTag(
  boxW: number,
  arrows: readonly number[],
  pkg: string,
): { x: number; w: number; text: string } {
  const full = moduleText(pkg);
  const short = shortText(pkg);
  const fits = (x: number, w: number): boolean => x + w <= boxW - 2;
  const at = (text: string): { x: number; w: number; text: string } => {
    const w = tagWidth(text);
    let x = TAG_X;
    for (const a of [...arrows].sort((p, q) => p - q)) if (x < a + 7 && x + w > a - 7) x = a + 7;
    return { x, w, text };
  };
  if (fits(TAG_X, tagWidth(full))) {
    const t = at(full);
    if (fits(t.x, t.w)) return t;
  }
  const t = at(short);
  return fits(t.x, t.w) ? t : { ...t, x: TAG_X };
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
  const data = p.chip && DATA_TYPES[p.chip.type];
  const value = p.token === null ? undefined : log.values[p.token];
  // a student's subclass of a data type says so in its recorded module
  const pkg = data && (value?.module ? packageOf(value.module) : value?.machine ? null : data);
  if (!pkg) return;
  el.classList.add('md-mod-chip', `md-mod-${moduleKey(pkg)}`);
  el.title = moduleTitle(pkg);
  el.setAttribute('aria-label', `${el.getAttribute('aria-label') ?? ''}, ${moduleTitle(pkg)}`);
}

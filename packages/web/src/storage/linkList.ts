/**
 * The saved changes to link code (CONTRACTS.md 10.14): one list of at most `MAX_WORKS`, each
 * belonging to a document. Code loaded by a link, or a file opened over it, is a new document, and a
 * save only ever adds or updates the entry of the editor's document. When it is unsure which
 * document a text belongs to, the caller takes a new id: the worst outcome is an extra entry.
 * Pure functions of the list, and the storage.
 */

import type { KV } from './autosave';

export const LINK_LIST_KEY = 'machines.linkwork.list.v1';
/** Keys of earlier builds, turned into entries: the one slot, its data files, and a second slot. */
export const OLD_KEY = 'machines.linkwork.v1';
export const OLD_FILES_KEY = 'machines.linkwork.files.v1';
export const OLD_PREV_KEY = 'machines.linkwork.prev.v1';
export const MAX_WORKS = 5;

export interface Work {
  id: string;
  source: string;
  /** Data files the link brought, by the names the link used. The files are not kept. */
  files: string[];
  /** Order of the last save; the highest is the newest. */
  n: number;
}

/** What a save needs of a link document. `last`: the text it last saved or took from the list. */
export interface Entry {
  id: string;
  last: string | null;
}

export const newestFirst = (list: readonly Work[]): Work[] => [...list].sort((a, b) => b.n - a.n);

/** Adds or updates the entry of `doc`. Returns the list and the document as it now is. */
export function saveWork(
  list: readonly Work[],
  doc: Entry,
  work: { source: string; files: string[] },
  newId: () => string,
): { list: Work[]; doc: Entry } {
  const n = Math.max(0, ...list.map((w) => w.n)) + 1;
  let { id } = doc;
  const own = list.find((w) => w.id === id);
  // Another tab took this entry over and changed it: leave theirs, continue as a new document.
  if (own && own.source !== doc.last) id = newId();
  const same = list.find((w) => w.id !== id && w.source === work.source);
  const rest = list.filter((w) => w.id !== id && w !== same);
  const entry = { id: same?.id ?? id, source: work.source, files: work.files, n };
  return {
    list: newestFirst([entry, ...rest]).slice(0, MAX_WORKS),
    // Merged into another document's entry: never overwrite that one with later typing.
    doc: same ? { id: newId(), last: null } : { id, last: work.source },
  };
}

const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? 'null') as unknown;
  } catch {
    return null;
  }
};

const get = (kv: KV, key: string): string | null => {
  try {
    return kv.getItem(key);
  } catch {
    return null;
  }
};

function stored(kv: KV): Work[] {
  const v = parse(get(kv, LINK_LIST_KEY));
  if (!Array.isArray(v)) return [];
  return v.flatMap((e: unknown) => {
    const w = e as Partial<Record<keyof Work, unknown>> | null;
    return typeof w?.id === 'string' && typeof w.source === 'string' && w.source.trim()
      ? [{ id: w.id, source: w.source, files: names(w.files), n: Number(w.n) || 0 }]
      : [];
  });
}

/** FNV-1a, enough to tell one saved program from another. */
export function digest(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${s.length}:${(h >>> 0).toString(16)}`;
}

/** What earlier builds saved, newest first. */
function old(kv: KV): { source: string; files: string[] }[] {
  const prev = parse(get(kv, OLD_PREV_KEY)) as { code?: unknown; files?: unknown } | null;
  return [
    { source: get(kv, OLD_KEY), files: names(parse(get(kv, OLD_FILES_KEY))) },
    { source: prev?.code, files: names(prev?.files) },
  ].filter((w): w is { source: string; files: string[] } => {
    return typeof w.source === 'string' && w.source.trim() !== '';
  });
}

/** The saved works, newest first, with what an earlier build saved. Never throws. */
export function readList(kv: KV | null): Work[] {
  if (!kv) return [];
  const list = stored(kv);
  const extra = old(kv).filter((o) => !list.some((w) => w.source === o.source));
  const top = Math.max(0, ...list.map((w) => w.n));
  const added = extra.map((o, i) => ({
    id: `old-${digest(o.source)}`,
    ...o,
    n: top + extra.length - i,
  }));
  return newestFirst([...added, ...list]).slice(0, MAX_WORKS);
}

/** Writes the list. The old keys go only once it is written. False when the browser refused. */
export function writeList(kv: KV | null, list: readonly Work[]): boolean {
  if (!kv) return false;
  try {
    kv.setItem(LINK_LIST_KEY, JSON.stringify(list));
  } catch {
    return false;
  }
  try {
    for (const key of [OLD_KEY, OLD_FILES_KEY, OLD_PREV_KEY]) kv.removeItem(key);
  } catch {
    // they are read again and found in the list
  }
  return true;
}

const shorten = (line: string): string => (line.length > 40 ? `${line.slice(0, 39)}…` : line);

/**
 * The line a program is recognised by: the first that is not a comment, a docstring or part of an
 * import. A program of imports only is known by its last one.
 */
function mainLine(lines: readonly string[]): string {
  let docstring = '';
  let importing = false;
  let lastImport = '';
  for (const line of lines) {
    if (docstring) {
      if (line.includes(docstring)) docstring = '';
    } else if (importing) {
      importing = !line.includes(')') && (line.endsWith('\\') || lastImport.includes('('));
    } else if (/^(import|from)\s/.test(line)) {
      lastImport = line;
      importing = (line.includes('(') && !line.includes(')')) || line.endsWith('\\');
    } else {
      const quote = /^[rRuU]?("""|''')/.exec(line)?.[1];
      if (quote) {
        if (!line.slice(line.indexOf(quote) + 3).includes(quote)) docstring = quote;
      } else if (line !== '' && !line.startsWith('#')) return line;
    }
  }
  return lastImport || (lines.find((l) => l !== '') ?? '');
}

const trimmedLines = (source: string): string[] =>
  source
    .replace(/\s+$/, '')
    .split('\n')
    .map((l) => l.trim());

/** How a work is told apart in the menu: its main line and its length. */
export function workLabel(source: string): string {
  const lines = trimmedLines(source);
  return `${shorten(mainLine(lines))} (${lines.length} ${lines.length === 1 ? 'line' : 'lines'})`;
}

/**
 * Labels for works listed together, all different: where two would read the same, each adds its
 * first line that differs, and a number if that is still not enough.
 */
export function workLabels(sources: readonly string[]): string[] {
  const base = sources.map(workLabel);
  const lines = sources.map(trimmedLines);
  const told = base.map((label, i) => {
    const group = lines.filter((_, j) => base[j] === label);
    if (group.length < 2) return label;
    const k = lines[i]!.findIndex((l, n) => l !== '' && group.some((other) => other[n] !== l));
    return k < 0 ? label : `${label}: ${shorten(lines[i]![k]!)}`;
  });
  return told.map((label, i) => {
    const before = told.slice(0, i).filter((l) => l === label).length;
    return before ? `${label} [${before + 1}]` : label;
  });
}

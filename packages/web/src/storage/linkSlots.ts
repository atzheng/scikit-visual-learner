/**
 * The storage of changes to link code (CONTRACTS.md 10.14): two slots, the current work and the one
 * before it. `saveWork` and `promote` are the rules, as pure functions of the slots; `readSlots`
 * and `writeSlots` are the storage. Changed work is only thrown away by a third work.
 */

import type { KV } from './autosave';

export const LINK_WORK_KEY = 'machines.linkwork.v1';
/** Names of the data files that came with the link of that work (JSON array). The files are not kept. */
export const LINK_WORK_FILES_KEY = 'machines.linkwork.files.v1';
/** The work before the current one, as JSON `{code, files}`. */
export const LINK_PREV_KEY = 'machines.linkwork.prev.v1';

export interface LinkWork {
  code: string;
  /** Data files the link brought, by the names the link used. */
  files: string[];
}

export interface Slots {
  cur: LinkWork | null;
  prev: LinkWork | null;
}

export const NO_SLOTS: Slots = { cur: null, prev: null };

/**
 * Saves `work`. `mine` is the text this page last saved or restored: a slot that still holds it is
 * the same work going on and is overwritten. Anything else there (work from before this code was
 * loaded, or written by another tab) moves to the previous slot.
 */
export function saveWork(s: Slots, mine: string | null, work: LinkWork): Slots {
  const goesOn = s.cur === null || s.cur.code === work.code || s.cur.code === mine;
  return { cur: work, prev: goesOn ? s.prev : s.cur };
}

/** A restore of `work`: it becomes the current work and what was current moves back. */
export function promote(s: Slots, work: LinkWork): Slots {
  if (s.cur?.code === work.code) return s;
  return { cur: work, prev: s.cur ?? s.prev };
}

const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [];

const get = (kv: KV, key: string): string | null => {
  try {
    return kv.getItem(key);
  } catch {
    return null;
  }
};

const json = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? 'null') as unknown;
  } catch {
    return null;
  }
};

/** A blank or unreadable slot counts as empty; a corrupt file list only loses the file warning. */
export function readSlots(kv: KV | null): Slots {
  if (!kv) return NO_SLOTS;
  const code = get(kv, LINK_WORK_KEY);
  const cur = code?.trim() ? { code, files: names(json(get(kv, LINK_WORK_FILES_KEY))) } : null;
  const p = json(get(kv, LINK_PREV_KEY)) as { code?: unknown; files?: unknown } | null;
  const prev =
    typeof p?.code === 'string' && p.code.trim() ? { code: p.code, files: names(p.files) } : null;
  return { cur, prev };
}

/**
 * Writes what differs. The previous slot goes first, so that the current one is only overwritten
 * once its content is safe. False when the browser refused; nothing is lost then.
 */
export function writeSlots(kv: KV | null, before: Slots, after: Slots): boolean {
  if (!kv) return false;
  const moved = after.prev !== before.prev;
  try {
    if (moved) kv.setItem(LINK_PREV_KEY, JSON.stringify(after.prev));
  } catch {
    return false;
  }
  if (!after.cur) return true;
  try {
    kv.setItem(LINK_WORK_KEY, after.cur.code);
  } catch {
    try {
      if (moved) kv.setItem(LINK_PREV_KEY, JSON.stringify(before.prev));
    } catch {
      // the previous slot keeps a copy of the current one
    }
    return false;
  }
  try {
    kv.setItem(LINK_WORK_FILES_KEY, JSON.stringify(after.cur.files));
  } catch {
    // only the warning about data files is lost
  }
  return true;
}

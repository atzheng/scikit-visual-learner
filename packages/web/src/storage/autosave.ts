/**
 * Autosave of the editor source to localStorage (SPEC "User experience" 1). Pure policy plus a
 * debounced saver with injected timers; the wiring to the store is in storage/persist.ts.
 * Storage can be missing or throw (private windows, blocked site data): every access is guarded.
 */

import { fragmentPayload } from '../share/link';

export const AUTOSAVE_KEY = 'machines.source.v1';
/** Recovery copy of link code the reader edited. Never restored automatically (CONTRACTS.md 10.14). */
export const LINK_WORK_KEY = 'machines.linkwork.v1';
/** Names of the data files that came with the link of that work (JSON array). The files are not kept. */
export const LINK_WORK_FILES_KEY = 'machines.linkwork.files.v1';
export const AUTOSAVE_DELAY_MS = 600;

export type Origin = 'starter' | 'autosave' | 'link' | 'edited';

/** The part of Storage that autosave uses. */
export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage, or null when the browser denies access to it. */
export function getLocalStorage(): KV | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readAutosave(kv: KV | null): string | null {
  if (!kv) return null;
  try {
    const v = kv.getItem(AUTOSAVE_KEY);
    return v; // '' is a real save: an emptied editor stays empty
  } catch {
    return null;
  }
}

export function writeAutosave(kv: KV | null, source: string, key = AUTOSAVE_KEY): boolean {
  if (!kv) return false;
  try {
    kv.setItem(key, source);
    return true;
  } catch {
    return false; // quota or blocked: the page works without autosave
  }
}

export function clearAutosave(kv: KV | null): void {
  try {
    kv?.removeItem(AUTOSAVE_KEY);
  } catch {
    // nothing to do
  }
}

export interface LinkWork {
  code: string;
  /** Data files the link brought, by the names the link used. */
  files: string[];
}

/** The saved link work, or null when there is none. A blank slot counts as none. */
export function readLinkWork(kv: KV | null): LinkWork | null {
  if (!kv) return null;
  let code: string | null;
  try {
    code = kv.getItem(LINK_WORK_KEY);
  } catch {
    return null;
  }
  if (code === null || code.trim() === '') return null;
  let files: string[] = [];
  try {
    const v: unknown = JSON.parse(kv.getItem(LINK_WORK_FILES_KEY) ?? '[]');
    if (Array.isArray(v)) files = v.filter((n): n is string => typeof n === 'string');
  } catch {
    // a corrupt list only loses the warning about data files
  }
  return { code, files };
}

/**
 * What to do with the current editor state (CONTRACTS.md 10.14). The reader's own code lives in
 * the main slot. Code that arrived by link is never saved while untouched; once edited (origin
 * 'edited', which only link code reaches) it goes to the separate link slot, so it cannot
 * replace the reader's earlier work. The starter text is not saved, and returning to it clears
 * the main slot so an old autosave does not come back.
 *
 * The link slot (`saved`) is only overwritten by newer work: not by an emptied editor, not by the
 * starter (undo can bring it back over link code), and not by link code that was only run, still
 * exactly as it arrived (`linkSource`).
 */
export function autosaveAction(s: {
  origin: Origin;
  source: string;
  starter: string;
  linkSource?: string | null;
  saved?: string | null;
}): 'save' | 'save-link' | 'clear' | 'skip' {
  if (s.origin === 'link') return 'skip';
  if (s.origin === 'edited') {
    if (s.source.trim() === '' || s.source === s.starter) return 'skip';
    const untouched = s.source === s.linkSource;
    return untouched && s.saved != null && s.saved !== s.source ? 'skip' : 'save-link';
  }
  return s.source === s.starter ? 'clear' : 'save';
}

/** Load precedence: link code > autosave > starter example. */
export function chooseInitial(s: { hash: string; autosave: string | null; starter: string }): {
  source: string;
  origin: Origin;
} {
  // A link is opened later by the share loader; until then the page shows the starter.
  if (fragmentPayload(s.hash) !== null) return { source: s.starter, origin: 'starter' };
  if (s.autosave !== null) return { source: s.autosave, origin: 'autosave' };
  return { source: s.starter, origin: 'starter' };
}

export interface Autosaver {
  /** Call on every change; the save happens after the delay without further changes. */
  schedule(): void;
  /** Save now if a save is pending (page hide). */
  flush(): void;
}

export function createAutosaver(opts: {
  kv: KV | null;
  state(): { origin: Origin; source: string; linkSource?: string | null; files?: string[] };
  /** Called after link work was written to its slot. */
  onSaveLink?: (code: string) => void;
  starter: string;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  /** Called once, the first time a save fails (quota or blocked storage). */
  onFail?: () => void;
}): Autosaver {
  const setT = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let warned = false;
  const wrote = (ok: boolean): void => {
    if (!ok && !warned) {
      warned = true;
      opts.onFail?.();
    }
  };
  const apply = (): void => {
    timer = null;
    const s = opts.state();
    const saved = s.origin === 'edited' ? (readLinkWork(opts.kv)?.code ?? null) : null;
    const a = autosaveAction({ ...s, starter: opts.starter, saved });
    if (a === 'save') wrote(writeAutosave(opts.kv, s.source));
    else if (a === 'save-link') {
      const ok = writeAutosave(opts.kv, s.source, LINK_WORK_KEY);
      wrote(ok);
      if (!ok) return;
      writeAutosave(opts.kv, JSON.stringify(s.files ?? []), LINK_WORK_FILES_KEY);
      opts.onSaveLink?.(s.source);
    } else if (a === 'clear') clearAutosave(opts.kv);
  };
  return {
    schedule() {
      if (timer !== null) clearT(timer);
      timer = setT(apply, opts.delayMs ?? AUTOSAVE_DELAY_MS);
    },
    flush() {
      if (timer === null) return;
      clearT(timer);
      apply();
    },
  };
}

/**
 * Bringing back the reader's changes to link code (CONTRACTS.md 10.14). They are saved apart from
 * the reader's own code, in two slots (./linkSlots), and are only restored when the reader asks. A
 * restore keeps origin 'edited', so the restored code never overwrites the reader's own autosave.
 */

import { create } from 'zustand';
import { pushNotes } from '../files/filesStore';
import { dismissOpened } from '../files/openFiles';
import { STARTER_EXAMPLE } from '../course';
import { useShare } from '../share/shareState';
import { useStore } from '../store';
import { getLocalStorage, writeAutosave, type Origin } from './autosave';
import {
  NO_SLOTS,
  promote,
  readSlots,
  saveWork,
  writeSlots,
  type LinkWork,
  type Slots,
} from './linkSlots';

/** Digests of the notices the reader dismissed. */
export const DISMISSED_KEY = 'machines.linkwork.dismissed.v1';

interface LinkWorkState {
  /** The slots as last read. */
  slots: Slots;
  /** The text this page last saved or restored; see `saveWork`. */
  mine: string | null;
  dismissed: string[];
  /** Set by a restore, until the reader dismisses the message or the code changes. */
  restored: LinkWork | null;
  /** Names of the data files that belong to the link code in the editor. */
  files: string[];
}

export const useLinkWork = create<LinkWorkState>()(() => ({
  slots: NO_SLOTS,
  mine: null,
  dismissed: [],
  restored: null,
  files: [],
}));

/** Saves a pending autosave now; storage/persist.ts provides it. */
let flush: () => void = () => {};
export const setFlush = (f: () => void): void => void (flush = f);
export const flushAutosave = (): void => flush();

export const refreshSlots = (): void =>
  useLinkWork.setState({ slots: readSlots(getLocalStorage()) });

function readDismissed(): string[] {
  try {
    return getLocalStorage()?.getItem(DISMISSED_KEY)?.split(',') ?? [];
  } catch {
    return [];
  }
}

/** At page start. */
export function loadLinkWork(): void {
  useLinkWork.setState({ mine: null, dismissed: readDismissed(), files: [] });
  refreshSlots();
}

/** Other code is about to be loaded: what is saved now is older work, not to be overwritten. */
export function startNewWork(files: string[]): void {
  useLinkWork.setState({ mine: null, files });
  refreshSlots();
}

export function noteSaved(code: string): void {
  useLinkWork.setState({ mine: code });
  refreshSlots();
}

/** The saved work to offer: the newest that is neither in the editor nor being edited here. */
export function offerOf(slots: Slots, source: string, mine: string | null): LinkWork | null {
  const other = [slots.cur, slots.prev].find((w) => w && w.code !== source && w.code !== mine);
  return other ?? null;
}

/** True when changing the link code just loaded would throw away the older saved work. */
export function atRisk({ cur, prev }: Slots, source: string, origin: Origin): boolean {
  if (origin !== 'link' || !cur || !prev || cur.code === prev.code) return false;
  return cur.code !== source && prev.code !== source;
}

/** FNV-1a, enough to tell one saved program from another. */
function digest(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${s.length}:${(h >>> 0).toString(16)}`;
}

/** A warning that work is about to be lost is told apart, so an earlier dismissal does not hide it. */
export const noticeKey = (work: LinkWork, risk: boolean): string =>
  digest(work.code) + (risk ? '!' : '');

/** Hides the notice; nothing is deleted. */
export function dismissLinkWork(): void {
  const { slots, mine, restored, dismissed } = useLinkWork.getState();
  const { source, origin } = useStore.getState();
  const work = offerOf(slots, source, mine);
  const next = work
    ? [...dismissed, noticeKey(work, atRisk(slots, source, origin))].slice(-6)
    : dismissed;
  writeAutosave(getLocalStorage(), next.join(','), DISMISSED_KEY);
  useLinkWork.setState({ dismissed: next, restored: null });
}

/** The code before the last restore, so that undo gives it back its origin too. */
let undo: { source: string; origin: Origin; files: string[]; code: LinkWork } | null = null;

/** Other code was loaded: the last restore no longer matters. */
export function forgetRestore(): void {
  undo = null;
  useLinkWork.setState({ restored: null });
}

const refuse = (kind: 'error' | 'warn', text: string): false => {
  pushNotes([{ kind, text }]);
  return false;
};

/** Puts the chosen saved work in the editor. False when nothing was done. */
function restore(choose: (slots: Slots, source: string) => LinkWork | null): boolean {
  if (useStore.getState().running) {
    return refuse('error', 'Stop the run before restoring your code.');
  }
  flush(); // the reader's own latest keystrokes, before the editor is replaced
  const before = useStore.getState();
  const { mine, files } = useLinkWork.getState();
  const kv = getLocalStorage();
  const stored = readSlots(kv); // read now: another tab may have saved since
  const work = choose(stored, before.source);
  if (!work) return refuse('warn', 'Your changed link code is already in the editor.');
  // Changed link code in the editor is saved before it is replaced.
  const changed =
    before.origin === 'edited' &&
    before.source.trim() !== '' &&
    before.source !== STARTER_EXAMPLE &&
    before.source !== useShare.getState().linkSource;
  const kept = changed ? saveWork(stored, mine, { code: before.source, files }) : stored;
  const next = promote(kept, work);
  const moved = next.cur !== stored.cur || next.prev !== stored.prev;
  if (moved && !writeSlots(kv, stored, next)) {
    return refuse(
      'error',
      'The browser could not save your current code, so nothing was restored.',
    );
  }
  forgetRestore();
  dismissOpened();
  useLinkWork.setState({ slots: next, mine: work.code, files: work.files });
  // The editor turns this into one transaction, so undo brings the old code back.
  useStore.setState({ source: work.code, origin: 'edited' });
  undo = { source: before.source, origin: before.origin, files, code: work };
  useLinkWork.setState({ restored: work });
  document.querySelector<HTMLElement>('#pane-editor .cm-content')?.focus();
  return true;
}

/** The notice's button. */
export const restoreOffer = (): boolean =>
  restore((slots, source) => offerOf(slots, source, useLinkWork.getState().mine));

/** The menu item: the newest saved work that is not in the editor. */
export const restoreFromMenu = (): boolean =>
  restore((slots, source) => [slots.cur, slots.prev].find((w) => w && w.code !== source) ?? null);

/** True when the menu has something to restore. */
export function canRestore(): boolean {
  const { cur, prev } = readSlots(getLocalStorage());
  return cur !== null || prev !== null;
}

useStore.subscribe((s, prev) => {
  if (s.source === prev.source) return;
  if (useLinkWork.getState().restored && s.source !== undo?.code.code) {
    useLinkWork.setState({ restored: null });
  }
  if (!undo) return;
  // Undo and redo of the restore move the origin, and which work goes on, with the code.
  if (s.source === undo.source && s.origin === 'edited') {
    useLinkWork.setState({ mine: s.source, files: undo.files });
    useStore.setState({ origin: undo.origin });
  } else if (s.source === undo.code.code) {
    useLinkWork.setState({ mine: s.source, files: undo.code.files });
    if (s.origin !== 'edited') useStore.setState({ origin: 'edited' });
  }
});

/** Data files of this work that are not loaded now (they are not kept across a reload). */
export function missingFiles(work: LinkWork, loaded: readonly { name: string }[]): string[] {
  return work.files.filter((n) => !loaded.some((f) => f.name === n));
}

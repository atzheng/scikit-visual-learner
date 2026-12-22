/**
 * Bringing back the reader's changes to link code (CONTRACTS.md 10.14). They are saved apart from
 * the reader's own code and are only restored when the reader asks. A restore keeps origin
 * 'edited', so the restored code never overwrites the reader's own autosave.
 */

import { create } from 'zustand';
import { pushNotes } from '../files/filesStore';
import { dismissOpened } from '../files/openFiles';
import { useStore } from '../store';
import {
  getLocalStorage,
  readLinkWork,
  writeAutosave,
  type LinkWork,
  type Origin,
} from './autosave';

/** A digest of the work whose notice the reader dismissed. */
export const DISMISSED_KEY = 'machines.linkwork.dismissed.v1';

interface LinkWorkState {
  /** Saved work found when the page or a link was opened. Held here even if the slot moves on. */
  offer: LinkWork | null;
  /** The reader dismissed the notice for this work. */
  dismissed: boolean;
  /** Newer link work has since been saved over `offer`, so only this page still has it. */
  replaced: boolean;
  /** Set by a restore, until the reader dismisses the message or the code changes. */
  restored: LinkWork | null;
  /** Names of the data files that belong to the link code in the editor. */
  files: string[];
}

export const useLinkWork = create<LinkWorkState>()(() => ({
  offer: null,
  dismissed: false,
  replaced: false,
  restored: null,
  files: [],
}));

/** Saves a pending autosave now; storage/persist.ts provides it. */
let flush: () => void = () => {};
export const setFlush = (f: () => void): void => void (flush = f);
export const flushAutosave = (): void => flush();

/** FNV-1a, enough to tell one saved program from another. */
function digest(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${s.length}:${(h >>> 0).toString(16)}`;
}

function wasDismissed(code: string): boolean {
  try {
    return getLocalStorage()?.getItem(DISMISSED_KEY) === digest(code);
  } catch {
    return false;
  }
}

export function offerLinkWork(work: LinkWork | null): void {
  useLinkWork.setState({
    offer: work,
    dismissed: work !== null && wasDismissed(work.code),
    replaced: false,
  });
}

export const setLinkFiles = (files: string[]): void => useLinkWork.setState({ files });

export function noteSaved(code: string): void {
  const { offer } = useLinkWork.getState();
  if (offer) useLinkWork.setState({ replaced: code !== offer.code });
}

/** Hides the notice; nothing is deleted. */
export function dismissLinkWork(): void {
  const { offer, restored } = useLinkWork.getState();
  if (restored) return useLinkWork.setState({ restored: null });
  if (offer) writeAutosave(getLocalStorage(), digest(offer.code), DISMISSED_KEY);
  useLinkWork.setState({ dismissed: true });
}

/** The code before the last restore, so that undo gives it back its origin too. */
let undo: { source: string; origin: Origin; code: string } | null = null;

/** Other code was loaded: the last restore no longer matters. */
export function forgetRestore(): void {
  undo = null;
  useLinkWork.setState({ restored: null });
}

function restore(work: LinkWork): void {
  if (useStore.getState().running) {
    pushNotes([{ kind: 'error', text: 'Stop the run before restoring your code.' }]);
    return;
  }
  flush(); // the reader's own latest keystrokes, before the editor is replaced
  const before = useStore.getState();
  if (before.source === work.code) return;
  forgetRestore();
  dismissOpened();
  setLinkFiles(work.files);
  // The editor turns this into one transaction, so undo brings the old code back.
  useStore.setState({ source: work.code, origin: 'edited' });
  undo = { source: before.source, origin: before.origin, code: work.code };
  useLinkWork.setState({ offer: null, restored: work });
  document.querySelector<HTMLElement>('#pane-editor .cm-content')?.focus();
}

/** The notice's button: the work that was there when the page or link was opened. */
export function restoreOffer(): void {
  const { offer } = useLinkWork.getState();
  if (offer) restore(offer);
}

/** True when the menu has something to restore. */
export function canRestore(): boolean {
  return useLinkWork.getState().offer !== null || readLinkWork(getLocalStorage()) !== null;
}

/** The menu item: what is saved now, else the older work this page still holds. */
export function restoreFromMenu(): void {
  flush();
  const source = useStore.getState().source;
  const work = [readLinkWork(getLocalStorage()), useLinkWork.getState().offer].find(
    (w) => w && w.code !== source,
  );
  if (work) restore(work);
  else pushNotes([{ kind: 'warn', text: 'Your changed link code is already in the editor.' }]);
}

useStore.subscribe((s, prev) => {
  if (s.source === prev.source) return;
  if (useLinkWork.getState().restored && s.source !== undo?.code) {
    useLinkWork.setState({ restored: null });
  }
  if (!undo) return;
  // Undo and redo of the restore move the origin with the code.
  if (s.source === undo.source && s.origin === 'edited') {
    useStore.setState({ origin: undo.origin });
  } else if (s.source === undo.code && s.origin !== 'edited') {
    useStore.setState({ origin: 'edited' });
  }
});

/** Data files of this work that are not loaded now (they are not kept across a reload). */
export function missingFiles(work: LinkWork, loaded: readonly { name: string }[]): string[] {
  return work.files.filter((n) => !loaded.some((f) => f.name === n));
}

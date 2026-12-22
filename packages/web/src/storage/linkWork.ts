/**
 * The editor's document and bringing back changes to link code (CONTRACTS.md 10.14). The changes are
 * saved apart from the reader's own code, in the list of ./linkList, and are only restored when the
 * reader asks. A restore keeps origin 'edited', so it never overwrites the reader's own autosave.
 */

import { create } from 'zustand';
import { STARTER_EXAMPLE } from '../course';
import { pushNotes } from '../files/filesStore';
import { useShare } from '../share/shareState';
import { useStore } from '../store';
import { autosaveAction, getLocalStorage, writeAutosave, type Origin } from './autosave';
import { digest, readList, saveWork, writeList, type Doc, type Work } from './linkList';

/** Digests of the works whose notice the reader dismissed. */
export const DISMISSED_KEY = 'machines.linkwork.dismissed.v1';

let count = 0;
/** Unique across tabs and reloads. */
const newId = (): string =>
  `${Date.now().toString(36)}-${++count}-${Math.random().toString(36).slice(2, 8)}`;

interface LinkWorkState {
  /** The saved works as last read, newest first. */
  list: Work[];
  doc: Doc;
  /** Names of the data files that belong to the document in the editor. */
  files: string[];
  dismissed: string[];
  /** Set by a restore, until the reader dismisses the message or the code changes. */
  restored: Work | null;
}

export const useLinkWork = create<LinkWorkState>()(() => ({
  list: [],
  doc: { id: newId(), last: null },
  files: [],
  dismissed: [],
  restored: null,
}));

/** Saves a pending autosave now; storage/persist.ts provides it. */
let flush: () => void = () => {};
export const setFlush = (f: () => void): void => void (flush = f);

export const refreshList = (): void => useLinkWork.setState({ list: readList(getLocalStorage()) });

/** Saves link code under the editor's document. False when the browser refused. */
export function saveLink(source: string): boolean {
  const kv = getLocalStorage();
  const { doc, files } = useLinkWork.getState();
  const next = saveWork(readList(kv), doc, { source, files }, newId);
  const ok = writeList(kv, next.list);
  if (ok) useLinkWork.setState({ doc: next.doc, list: next.list });
  return ok;
}

/** Whether the editor holds changed link code, which belongs in the list. */
function isChangedLinkWork(s: { source: string; origin: Origin }): boolean {
  const { linkSource } = useShare.getState();
  return autosaveAction({ ...s, starter: STARTER_EXAMPLE, linkSource }) === 'save-link';
}

/** One side of a replacement, with the document it was when it was last left. */
interface Side {
  source: string;
  files: string[];
  doc: Doc;
}
/** A wholesale replacement of the editor's code, kept to follow undo and redo across it. */
interface Boundary {
  from: Side;
  to: Side;
  /** For a restore: the origin that undoing it gives back. */
  origin?: Origin;
}
let boundaries: Boundary[] = [];
let replacing = false;

/**
 * Replaces the editor's code by `apply` and starts a new document (or takes over `entry`'s). What
 * is in the editor is saved first.
 */
export function replaceDocument(apply: () => void, files: string[], entry?: Work): void {
  flush(); // the latest keystrokes, before the editor is replaced
  const before = useStore.getState();
  const was = useLinkWork.getState();
  const from = { source: before.source, files: was.files, doc: was.doc };
  const doc: Doc = entry ? { id: entry.id, last: entry.source } : { id: newId(), last: null };
  useLinkWork.setState({
    doc,
    files,
    restored: null,
  });
  // Other code was loaded: earlier restores no longer give an origin back.
  if (!entry) for (const b of boundaries) delete b.origin;
  replacing = true;
  try {
    apply();
  } finally {
    replacing = false;
  }
  const source = useStore.getState().source;
  if (source !== from.source) {
    const to = { source, files, doc };
    const origin = entry ? { origin: before.origin } : {};
    boundaries = [...boundaries.slice(-49), { from, to, ...origin }];
  }
  refreshList();
}

useStore.subscribe((s, prev) => {
  if (replacing || s.source === prev.source) return;
  if (useLinkWork.getState().restored) useLinkWork.setState({ restored: null });
  // Undo or redo across a replacement: go back to the document that side was. Should its entry have
  // been changed since, `saveWork` sees that and takes a new id.
  let undone = false;
  let found: Boundary | undefined;
  for (let i = boundaries.length - 1; i >= 0 && !found; i--) {
    const b = boundaries[i]!;
    undone = prev.source === b.to.source && s.source === b.from.source;
    if (undone || (prev.source === b.from.source && s.source === b.to.source)) found = b;
  }
  if (!found) return;
  if (isChangedLinkWork(prev)) saveLink(prev.source);
  const [left, reached] = undone ? [found.to, found.from] : [found.from, found.to];
  left.doc = useLinkWork.getState().doc;
  useLinkWork.setState({ doc: reached.doc, files: reached.files });
  const origin = found.origin && (undone ? found.origin : 'edited');
  if (origin && origin !== s.origin) useStore.setState({ origin });
});

function readDismissed(): string[] {
  try {
    return getLocalStorage()?.getItem(DISMISSED_KEY)?.split(',') ?? [];
  } catch {
    return [];
  }
}

/** At page start: reads the list, and turns what an earlier build saved into entries. */
export function loadLinkWork(): void {
  const kv = getLocalStorage();
  const list = readList(kv);
  if (list.length) writeList(kv, list);
  boundaries = [];
  useLinkWork.setState({
    list,
    doc: { id: newId(), last: null },
    files: [],
    dismissed: readDismissed(),
    restored: null,
  });
}

/** The saved work to offer: the newest of another document than the one in the editor. */
export function offerOf(list: readonly Work[], doc: Doc, source: string): Work | null {
  return list.find((w) => w.id !== doc.id && w.source !== source) ?? null;
}

/** Hides the notice; nothing is deleted. */
export function dismissLinkWork(): void {
  const { list, doc, restored, dismissed } = useLinkWork.getState();
  const work = restored ? null : offerOf(list, doc, useStore.getState().source);
  const next = work ? [...dismissed, digest(work.source)].slice(-10) : dismissed;
  writeAutosave(getLocalStorage(), next.join(','), DISMISSED_KEY);
  useLinkWork.setState({ dismissed: next, restored: null });
}

const refuse = (kind: 'error' | 'warn', text: string): false => {
  pushNotes([{ kind, text }]);
  return false;
};

/** Puts a saved work in the editor. False when nothing was done. */
export function restoreWork(id: string): boolean {
  if (useStore.getState().running) {
    return refuse('error', 'Stop the run before restoring your code.');
  }
  // Read before saving the editor's code, which can push the oldest work out.
  const work = readList(getLocalStorage()).find((w) => w.id === id);
  if (!work) return refuse('warn', 'Those changes are no longer saved.');
  flush();
  const now = useStore.getState();
  if (work.source === now.source) return refuse('warn', 'That code is already in the editor.');
  const unsaved =
    isChangedLinkWork(now) && !readList(getLocalStorage()).some((w) => w.source === now.source);
  if (unsaved && !saveLink(now.source)) {
    return refuse(
      'error',
      'The browser could not save your current code, so nothing was restored.',
    );
  }
  // The editor turns this into one transaction, so undo brings the old code back.
  replaceDocument(
    () => useStore.setState({ source: work.source, origin: 'edited' }),
    work.files,
    work,
  );
  useLinkWork.setState({ restored: work });
  document.querySelector<HTMLElement>('#pane-editor .cm-content')?.focus();
  return true;
}

/** Data files of this work that are not loaded now (they are not kept across a reload). */
export function missingFiles(work: Work, loaded: readonly { name: string }[]): string[] {
  return work.files.filter((n) => !loaded.some((f) => f.name === n));
}

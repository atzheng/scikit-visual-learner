/**
 * Bringing back changes to link code (CONTRACTS.md 10.14). The changes are saved apart from the
 * reader's own code, in the list of ./linkList, and are only restored when the reader asks. A restore
 * is a link document (./doc), so it never overwrites the reader's own autosave.
 */

import { create } from 'zustand';
import { STARTER_EXAMPLE } from '../course';
import { pushNotes } from '../files/filesStore';
import { useStore } from '../store';
import { autosaveAction, getLocalStorage, writeAutosave } from './autosave';
import { docState, linkDoc, newId, type Doc, type LinkDoc } from './doc';
import { digest, readList, saveWork, writeList, type Work } from './linkList';

/** Digests of the works whose notice the reader dismissed. */
export const DISMISSED_KEY = 'machines.linkwork.dismissed.v1';

interface LinkWorkState {
  /** The saved works as last read, newest first. */
  list: Work[];
  dismissed: string[];
  /** Set by a restore, until the reader dismisses the message or the code changes. */
  restored: Work | null;
}

export const useLinkWork = create<LinkWorkState>()(() => ({
  list: [],
  dismissed: [],
  restored: null,
}));

/** Saves a pending autosave now; storage/persist.ts provides it. */
let flush: () => void = () => {};
export const setFlush = (f: () => void): void => void (flush = f);
export const flushAutosave = (): void => flush();

export const refreshList = (): void => useLinkWork.setState({ list: readList(getLocalStorage()) });

/** The link documents that have saved or been restored, so restoring an entry again continues its one. */
let known: LinkDoc[] = [];

/** Saves link code under its document. False when the browser refused. */
export function saveLink(doc: LinkDoc, source: string): boolean {
  const kv = getLocalStorage();
  const next = saveWork(readList(kv), doc, { source, files: doc.files }, newId);
  const ok = writeList(kv, next.list);
  if (ok) {
    Object.assign(doc, next.doc);
    if (!known.includes(doc)) known.push(doc);
    useLinkWork.setState({ list: next.list });
  }
  return ok;
}

useStore.subscribe((s, prev) => {
  if (s.source === prev.source && s.doc === prev.doc) return;
  if (useLinkWork.getState().restored) useLinkWork.setState({ restored: null });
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
  known = [];
  useLinkWork.setState({
    list,
    dismissed: readDismissed(),
    restored: null,
  });
}

/** The saved work to offer: the newest of another document than the one in the editor. */
export function offerOf(list: readonly Work[], doc: Doc, source: string): Work | null {
  const id = doc.kind === 'link' ? doc.id : null;
  return list.find((w) => w.id !== id && w.source !== source) ?? null;
}

/** Hides the notice; nothing is deleted. */
export function dismissLinkWork(): void {
  const { list, restored, dismissed } = useLinkWork.getState();
  const { doc, source } = useStore.getState();
  const work = restored ? null : offerOf(list, doc, source);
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
  const { doc, source, origin } = now;
  const linkSource = doc.kind === 'link' ? doc.linkSource : null;
  const changed =
    autosaveAction({ origin, source, starter: STARTER_EXAMPLE, linkSource }) === 'save-link';
  const unsaved = changed && !readList(getLocalStorage()).some((w) => w.source === source);
  if (unsaved && doc.kind === 'link' && !saveLink(doc, source)) {
    return refuse(
      'error',
      'The browser could not save your current code, so nothing was restored.',
    );
  }
  // Continue the document that last saved this entry; else (another tab, a reload) it is a new one.
  let target = known.find((d) => d.id === work.id && d.last === work.source);
  if (!target) {
    const { id, files } = work;
    const code = work.source;
    target = linkDoc({ id, last: code, linkSource: null, loaded: code, files, touched: true });
    known.push(target);
  }
  // The editor turns this into one transaction, so undo brings the old code back.
  useStore.setState(docState(work.source, target));
  useLinkWork.setState({ restored: work });
  document.querySelector<HTMLElement>('#pane-editor .cm-content')?.focus();
  return true;
}

/** Data files of this work that are not loaded now (they are not kept across a reload). */
export function missingFiles(work: Work, loaded: readonly { name: string }[]): string[] {
  return work.files.filter((n) => !loaded.some((f) => f.name === n));
}

/**
 * Files the student picks or drops: `.py`/`.ipynb` go into the editor, the rest to the data files.
 * Read in the browser only; nothing is sent anywhere.
 */

import { create } from 'zustand';
import { docState, linkDoc, type Doc } from '../storage/doc';
import { useStore } from '../store';
import { addUploads, pushNotes } from './filesStore';
import { checkCodeFile, isCodeFile, readCodeFile, type CodeResult } from './notebook';

/**
 * `name`: the file that last replaced the editor's code, until the student edits or runs.
 * `overLink`: that file when it was opened over link code, so it is saved apart from the reader's
 * own code (CONTRACTS.md 10.14), and the document it became. The page says so while the editor holds
 * that document (undo leaves it, redo comes back), until dismissed.
 */
export const useOpened = create<{
  name: string | null;
  overLink: { name: string; doc: Doc } | null;
}>()(() => ({ name: null, overLink: null }));

export const dismissOpened = (): void => useOpened.setState({ name: null, overLink: null });

const refuseWhileRunning = (file: File): boolean => {
  if (!useStore.getState().running) return false;
  note(`Stop the run before opening ${file.name}.`);
  return true;
};

const note = (text: string): void => pushNotes([{ kind: 'error', text }]);

/** The last open wins when several reads overlap. */
let seq = 0;

async function openCode(file: File): Promise<void> {
  const mine = ++seq;
  if (refuseWhileRunning(file)) return;
  const early = checkCodeFile(file);
  if (early) return note(early);
  let r: CodeResult;
  try {
    r = readCodeFile(file.name, new Uint8Array(await file.arrayBuffer()));
  } catch {
    r = { ok: false, error: `${file.name} could not be read.` };
  }
  if (mine !== seq) return;
  if (!r.ok) return note(r.error);
  if (refuseWhileRunning(file)) return; // a run can start while the file is read
  const { doc: old, setSource } = useStore.getState();
  useOpened.setState({ name: null });
  // The editor turns this into one transaction, so undo brings the old code back.
  let overLink: { name: string; doc: Doc } | null = null;
  if (old.kind === 'link') {
    // Over link code the file is a new document, saved apart from the changes it replaces.
    const { files } = old;
    const doc = linkDoc({ linkSource: null, loaded: r.code, files, touched: true });
    useStore.setState(docState(r.code, doc));
    overLink = { name: file.name, doc };
  } else setSource(r.code);
  useOpened.setState({ name: file.name, overLink });
  document.querySelector<HTMLElement>('#pane-editor .cm-content')?.focus();
}

export async function openFiles(list: File[]): Promise<void> {
  const code = list.filter((f) => isCodeFile(f.name));
  const other = list.filter((f) => !isCodeFile(f.name));
  const data = other.filter((f) => /\.csv$/i.test(f.name));
  for (const f of other) {
    if (!data.includes(f)) note(`${f.name} is not a .py, .ipynb or .csv file.`);
  }
  // Code first and not after the data: copying a CSV into Python waits for a run to end.
  let opening: Promise<void> | undefined;
  if (code.length > 1) note('Choose one .py or .ipynb file at a time.');
  else if (code[0]) opening = openCode(code[0]);
  await Promise.all([opening, data.length ? addUploads(data) : undefined]);
}

useStore.subscribe((s, prev) => {
  // The undo hint is about the code as opened: an edit, an undo or a run makes it stale.
  if (
    useOpened.getState().name !== null &&
    (s.source !== prev.source || s.runSeq !== prev.runSeq)
  ) {
    useOpened.setState({ name: null });
  }
});

/**
 * Files the student picks or drops: `.py`/`.ipynb` go into the editor, the rest to the data files.
 * Read in the browser only; nothing is sent anywhere.
 */

import { create } from 'zustand';
import { useStore } from '../store';
import { addUploads, pushNotes } from './filesStore';
import { checkCodeFile, isCodeFile, readCodeFile, type CodeResult } from './notebook';

/** The file that last replaced the editor's code, until the student edits or runs. */
export const useOpened = create<{ name: string | null; fromLink: boolean }>()(() => ({
  name: null,
  fromLink: false,
}));

const note = (text: string): void => pushNotes([{ kind: 'error', text }]);

/** The last open wins when several reads overlap. */
let seq = 0;

async function openCode(file: File): Promise<void> {
  const mine = ++seq;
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
  const before = useStore.getState();
  if (before.running) return note(`Stop the run before opening ${file.name}.`);
  useOpened.setState({ name: null });
  // The editor turns this into one transaction, so undo brings the old code back.
  before.setSource(r.code);
  useOpened.setState({
    name: file.name,
    fromLink: before.origin === 'link' || before.origin === 'edited',
  });
  document.querySelector<HTMLElement>('#pane-editor .cm-content')?.focus();
}

export async function openFiles(list: File[]): Promise<void> {
  const code = list.filter((f) => isCodeFile(f.name));
  const other = list.filter((f) => !isCodeFile(f.name));
  const data = other.filter((f) => /\.csv$/i.test(f.name));
  for (const f of other) {
    if (!data.includes(f)) note(`${f.name} is not a .py, .ipynb or .csv file.`);
  }
  if (data.length) await addUploads(data);
  if (code.length > 1) note('Choose one .py or .ipynb file at a time.');
  else if (code[0]) await openCode(code[0]);
}

// The notice is about the code as opened: an edit, an undo or a run makes it stale.
useStore.subscribe((s, prev) => {
  if (useOpened.getState().name === null) return;
  if (s.source !== prev.source || s.runSeq !== prev.runSeq) useOpened.setState({ name: null });
});

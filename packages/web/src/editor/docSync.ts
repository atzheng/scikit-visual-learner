/**
 * Keeps the store and the editor's state on the same text of the same document (../storage/doc.ts).
 * A switch of document or an outside change of source goes from the store into one transaction;
 * after each transaction (typing, undo, redo) the store takes both from the editor's state.
 */

import { history } from '@codemirror/commands';
import type { EditorState, Extension, Transaction, TransactionSpec } from '@codemirror/state';
import { docExtension, docOf, docState, replaceSpec } from '../storage/doc';
import { useStore } from '../store';

/** The undo history with the document's identity in it. */
export const documentHistory = (): Extension => [history(), docExtension(useStore.getState().doc)];

/** After a transaction: the store takes the text and the document from the editor. */
export function writeBack(trs: readonly Transaction[], state: EditorState): void {
  if (!trs.some((tr) => tr.docChanged || docOf(tr.startState) !== docOf(tr.state))) return;
  const source = state.doc.toString();
  const doc = docOf(state);
  const s = useStore.getState();
  if (source !== s.source || doc !== s.doc) useStore.setState(docState(source, doc));
}

/**
 * Follows the store, at once: a switch must be in the history before anything else is typed.
 * Returns how to stop.
 */
export function followStore(editor: {
  readonly state: EditorState;
  dispatch(spec: TransactionSpec): void;
}): () => void {
  const sync = (): void => {
    const { source, doc } = useStore.getState();
    const spec = replaceSpec(editor.state, source, doc);
    if (spec) editor.dispatch(spec);
  };
  const stop = useStore.subscribe(sync);
  sync();
  return stop;
}

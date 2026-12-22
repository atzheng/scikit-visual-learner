/**
 * Which document the editor's text belongs to (CONTRACTS.md 10.14): the reader's own code, or work
 * on code from a link. The identity is part of the CodeMirror state and is in the undo history, so
 * undo and redo bring it back together with its text. It is never worked out from the text.
 *
 * A document is one object for as long as the page lives: the history gives back that object, with
 * what has happened to it since (`touched`, and the list entry it saves to).
 */

import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';

export interface OwnDoc {
  readonly kind: 'own';
  readonly origin: 'starter' | 'autosave';
  /** The text as loaded, to tell whether there is unsaved work. */
  readonly loaded: string;
  /**
   * The text this document last took from the autosave slot or wrote there. It is not written again,
   * so coming back to it by undo or redo leaves what another tab has saved since.
   */
  stored: string;
}

export interface LinkDoc {
  readonly kind: 'link';
  /** Its entry in the list of link works, and the text it last saved there or took from it. */
  id: string;
  last: string | null;
  /** The code as it arrived by link; null for a restored work or an opened file. */
  readonly linkSource: string | null;
  readonly loaded: string;
  /** Data files that belong to it, by the names the link used. */
  files: string[];
  /** Edited or run since it arrived by link. */
  touched: boolean;
}

export type Doc = OwnDoc | LinkDoc;

export const ownDoc = (origin: OwnDoc['origin'], loaded: string): OwnDoc => ({
  kind: 'own',
  origin,
  loaded,
  stored: loaded,
});

let count = 0;
/** Unique across tabs and reloads. */
export const newId = (): string =>
  `${Date.now().toString(36)}-${++count}-${Math.random().toString(36).slice(2, 8)}`;

export const linkDoc = (
  d: Pick<LinkDoc, 'linkSource' | 'loaded' | 'files' | 'touched'> & Partial<LinkDoc>,
): LinkDoc => ({ kind: 'link', id: newId(), last: null, ...d });

export const originOf = (doc: Doc): 'starter' | 'autosave' | 'link' | 'edited' =>
  doc.kind === 'own' ? doc.origin : doc.touched ? 'edited' : 'link';

/** The store's part for a text of a document. They only ever change together. */
export const docState = (source: string, doc: Doc) => ({ source, doc, origin: originOf(doc) });

const setDoc = StateEffect.define<Doc>();

const docField = StateField.define<Doc>({
  create: () => ownDoc('starter', ''),
  update(doc, tr) {
    for (const e of tr.effects) if (e.is(setDoc)) doc = e.value;
    return doc;
  },
});

export const docOf = (state: EditorState): Doc => state.field(docField);

/** The field, and its place in the history. Use together with `history()`. */
export const docExtension = (initial: Doc): Extension => [
  docField.init(() => initial),
  invertedEffects.of((tr) =>
    tr.effects.some((e) => e.is(setDoc)) ? [setDoc.of(docOf(tr.startState))] : [],
  ),
];

/** The transaction that makes the editor hold `source` of `doc`, or null when it does already. */
export function replaceSpec(state: EditorState, source: string, doc: Doc): TransactionSpec | null {
  const text = state.doc.toString();
  const moved = doc !== docOf(state);
  if (text === source && !moved) return null;
  return {
    changes: text === source ? [] : { from: 0, to: text.length, insert: source },
    effects: moved ? setDoc.of(doc) : [],
    // Its own undo step, so one undo brings the previous code back and does not eat typing.
    annotations: isolateHistory.of('full'),
  };
}

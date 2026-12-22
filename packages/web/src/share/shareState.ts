import { create } from 'zustand';
import { STARTER_EXAMPLE } from '../course';
import { addLinkFiles } from '../files/filesStore';
import { getLocalStorage, readAutosave } from '../storage/autosave';
import { docState, linkDoc, originOf, ownDoc } from '../storage/doc';
import { flushAutosave } from '../storage/linkWork';
import { useStore } from '../store';
import { decodeShare, fragmentPayload } from './link';
import { hasUnsavedWork, nextOrigin } from './origin';

interface ShareState {
  /** Message when the fragment could not be opened. */
  loadError: string | null;
  dismissError(): void;
}

export const useShare = create<ShareState>()((set) => ({
  loadError: null,
  dismissError: () => set({ loadError: null }),
}));

let loadSeq = 0;

/** origin: 'link' -> 'edited' on the first edit or Run. */
useStore.subscribe(() => {
  const { doc, source, running } = useStore.getState();
  if (doc.kind !== 'link' || doc.touched) return;
  if (nextOrigin('link', { source, running, linkSource: doc.linkSource }) === 'link') return;
  doc.touched = true;
  useStore.setState({ origin: originOf(doc) });
});

function clearHash(): void {
  history.replaceState(null, '', location.pathname + location.search);
}

/**
 * Opens a `#c=` link: valid code goes into the editor with origin 'link' and is never run; a bad
 * link leaves the editor alone and sets `loadError`. The hash is cleared afterwards so a reload
 * does not discard edits. Hashes that are not share links are ignored. With `confirmReplace`,
 * unsaved work or a run in progress is only replaced after the reader agrees. The last hash wins.
 */
export async function loadFromHash(
  hash: string,
  opts: { confirmReplace?: (msg: string) => boolean } = {},
): Promise<void> {
  const text = fragmentPayload(hash);
  if (text === null) return;
  const seq = ++loadSeq;
  const r = await decodeShare(text);
  if (seq !== loadSeq) return;
  clearHash();
  if (!r.ok) {
    useShare.setState({ loadError: r.error });
    return;
  }
  const s = useStore.getState();
  const unsaved = hasUnsavedWork({
    origin: s.origin,
    running: s.running,
    source: s.source,
    baseline: s.doc.loaded,
  });
  if (
    opts.confirmReplace &&
    unsaved &&
    !opts.confirmReplace(
      'Open the code from this link? Your current code in the editor will be replaced.',
    )
  ) {
    return;
  }
  const { code, files } = r.payload;
  const doc = linkDoc({
    linkSource: code,
    loaded: code,
    files: Object.keys(files ?? {}),
    touched: false,
  });
  useShare.setState({ loadError: null });
  useStore.setState(docState(code, doc));
  if (files) await addLinkFiles(files);
}

/** Leave link code and go back to the reader's own code: the autosave, else the starter example. */
export function backToMyCode(): void {
  loadSeq++;
  flushAutosave(); // what is pending may be the own code itself
  const saved = readAutosave(getLocalStorage());
  const source = saved ?? STARTER_EXAMPLE;
  useStore.setState(docState(source, ownDoc(saved === null ? 'starter' : 'autosave', source)));
  clearHash();
  const ed = document.querySelector<HTMLElement>('#pane-editor .cm-content');
  (ed ?? document.getElementById('pane-editor'))?.focus();
}

import { useEffect, useState } from 'react';
import { useFiles } from '../files/filesStore';
import { dismissOpened } from '../files/openFiles';
import { useStore } from '../store';
import { getLocalStorage } from './autosave';
import { MAX_WORKS, digest, readList, workLabels } from './linkList';
import { dismissLinkWork, missingFiles, offerOf, restoreWork, useLinkWork } from './linkWork';
import './linkWork.css';

/** Restores, and drops the notice about an opened file, which is no longer in the editor. */
function restore(id: string): boolean {
  const done = restoreWork(id);
  if (done) dismissOpened();
  return done;
}

/** Offers the newest saved changes to link code, and says what happened after a restore. */
export function RestoreNotice() {
  const { list, dismissed, restored } = useLinkWork();
  const doc = useStore((s) => s.doc);
  const source = useStore((s) => s.source);
  const origin = useStore((s) => s.origin);
  const loaded = useFiles((s) => s.files);
  const offer = offerOf(list, doc, source);
  const hidden = offer !== null && dismissed.includes(digest(offer.source));
  const work = restored ?? (hidden ? null : offer);

  let text = '';
  if (work) {
    if (restored) {
      text =
        'Restored your changes. Undo (Ctrl+Z, or Cmd+Z on a Mac) brings the previous code back.';
    } else if (origin === 'link') {
      text = 'You have changes to code from a link saved in this browser.';
    } else {
      text = 'You changed code from a link earlier, and your changes are saved in this browser.';
    }
    const missing = missingFiles(work, loaded);
    if (missing.length) {
      text += ` The data that came with the link (${missing.join(', ')}) is not kept. To get it back, open the link again, then choose your changes in the Menu.`;
    }
  }
  // The live region is mounted empty and filled a moment later, so screen readers announce it.
  const [shown, setShown] = useState('');
  useEffect(() => {
    if (!text) return setShown('');
    const t = window.setTimeout(() => setShown(text), 50);
    return () => window.clearTimeout(t);
  }, [text]);

  return (
    <div className={work ? 'banner' : 'banner-hidden'} data-testid="restore-notice">
      <span aria-hidden="true">ⓘ</span>
      <span className="banner-text" role="status">
        {shown}
      </span>
      {work && !restored && (
        <button type="button" onClick={() => restore(work.id)}>
          Restore
        </button>
      )}
      {work && (
        <button type="button" onClick={dismissLinkWork}>
          Dismiss
        </button>
      )}
    </div>
  );
}

/** The saved works that are not in the editor. Rendered each time the menu opens. */
export function RestoreMenuItems({ onDone }: { onDone(): void }) {
  const source = useStore((s) => s.source);
  const works = readList(getLocalStorage()).filter((w) => w.source !== source);
  if (!works.length) return null;
  const labels = workLabels(works.map((w) => w.source));
  return (
    <div
      className="restore-menu"
      role="group"
      aria-labelledby="restore-menu-title"
      aria-describedby="restore-menu-kept"
    >
      <p id="restore-menu-title">Restore changed link code</p>
      {works.map((w, i) => (
        <button
          key={w.id}
          type="button"
          role="menuitem"
          onClick={(e) => {
            const opener = e.currentTarget
              .closest('.menu')
              ?.querySelector<HTMLElement>(':scope > button');
            onDone(); // the item goes with the menu
            if (!restore(w.id)) opener?.focus();
          }}
        >
          <code>{labels[i]}</code>
        </button>
      ))}
      <p id="restore-menu-kept" className="muted">
        The last {MAX_WORKS} are kept.
      </p>
    </div>
  );
}

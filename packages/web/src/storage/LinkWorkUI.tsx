import { useEffect, useState } from 'react';
import { useFiles } from '../files/filesStore';
import { useStore } from '../store';
import {
  canRestore,
  dismissLinkWork,
  missingFiles,
  restoreFromMenu,
  restoreOffer,
  useLinkWork,
} from './linkWork';

/** Offers the reader's saved changes to link code, and says what happened after a restore. */
export function RestoreNotice() {
  const { offer, dismissed, replaced, restored } = useLinkWork();
  const source = useStore((s) => s.source);
  const origin = useStore((s) => s.origin);
  const loaded = useFiles((s) => s.files);
  const work = restored ?? (offer && !dismissed && offer.code !== source ? offer : null);

  let text = '';
  if (work) {
    if (restored) {
      text =
        'Restored your changes. Undo (Ctrl+Z, or Cmd+Z on a Mac) brings the previous code back.';
    } else if (replaced) {
      text = 'Your earlier changes to code from a link can still be restored until you reload.';
    } else if (origin === 'link') {
      text =
        'You have changes to code from a link saved in this browser. Changing this code will replace them.';
    } else {
      text = 'You changed code from a link earlier, and your changes are saved in this browser.';
    }
    const missing = missingFiles(work, loaded);
    if (missing.length) {
      text += ` The data that came with the link (${missing.join(', ')}) is not kept. To get it back, open the link again, then choose Menu, “Restore changed link code”.`;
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
        <button type="button" onClick={restoreOffer}>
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

/** Menu entry, there as long as something is saved. Rendered each time the menu opens. */
export function RestoreMenuItem({ onDone }: { onDone(): void }) {
  if (!canRestore()) return null;
  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        onDone();
        restoreFromMenu();
      }}
    >
      Restore changed link code
    </button>
  );
}

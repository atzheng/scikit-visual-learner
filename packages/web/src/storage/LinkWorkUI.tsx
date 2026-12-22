import { useEffect, useState } from 'react';
import { useFiles } from '../files/filesStore';
import { useStore } from '../store';
import {
  atRisk,
  canRestore,
  dismissLinkWork,
  missingFiles,
  noticeKey,
  offerOf,
  restoreFromMenu,
  restoreOffer,
  useLinkWork,
} from './linkWork';

/** Offers the reader's saved changes to link code, and says what happened after a restore. */
export function RestoreNotice() {
  const { slots, mine, dismissed, restored } = useLinkWork();
  const source = useStore((s) => s.source);
  const origin = useStore((s) => s.origin);
  const loaded = useFiles((s) => s.files);
  const offer = offerOf(slots, source, mine);
  const risk = atRisk(slots, source, origin);
  const hidden = offer !== null && dismissed.includes(noticeKey(offer, risk));
  const work = restored ?? (hidden ? null : offer);
  const two = slots.cur && slots.prev && slots.cur.code !== slots.prev.code;

  let text = '';
  if (work) {
    if (restored) {
      text =
        'Restored your changes. Undo (Ctrl+Z, or Cmd+Z on a Mac) brings the previous code back.';
      if (offer) text += ' Your changes to other linked code are saved too.';
    } else if (risk) {
      text =
        'Two sets of changes to code from links are saved in this browser, and only two are kept. If you change this code, the older set is thrown away.';
    } else {
      text =
        origin === 'link'
          ? 'You have changes to code from a link saved in this browser.'
          : 'You changed code from a link earlier, and your changes are saved in this browser.';
      if (two && offer === slots.cur && source !== slots.prev?.code) {
        text += ' An older set of changes is saved too.';
      }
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
      {work && offer && (
        <button type="button" onClick={restoreOffer}>
          {restored ? 'Restore the other changes' : 'Restore'}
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
      onClick={(e) => {
        const opener = e.currentTarget
          .closest('.menu')
          ?.querySelector<HTMLElement>(':scope > button');
        onDone(); // the item goes with the menu
        if (!restoreFromMenu()) opener?.focus();
      }}
    >
      Restore changed link code
    </button>
  );
}

/**
 * Files dragged onto the page (svl-8gw): a drop anywhere acts as one on the editor, so the browser
 * never opens the file and leaves the page. No React or DOM globals, so it is testable in Node.
 */

/** A drag over the page sends `dragover` many times a second; silence this long means it is gone. */
export const CUE_TIMEOUT_MS = 1000;

interface Options {
  open(files: File[]): void;
  /** Shows or hides the cue. */
  cue(on: boolean): void;
}

const hasFiles = (e: DragEvent): boolean =>
  !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

const inEditor = (e: Event): boolean => {
  const t = e.target as (Partial<Element> & Partial<Node>) | null;
  const el = t?.closest ? t : t?.parentElement;
  return !!el?.closest?.('#pane-editor');
};

/**
 * Listens in the capture phase on `win`, ahead of CodeMirror (which would insert a dropped file's
 * text). Drags without files (editor text, links, the pane dividers) are not touched. A drag that
 * started on this page (a figure image also carries 'Files') counts only over the editor.
 */
export function installFileDrop(win: EventTarget, { open, cue }: Options): () => void {
  let internal = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const hide = (): void => {
    clearTimeout(timer);
    cue(false);
  };
  const ours = (e: DragEvent): boolean => hasFiles(e) && (!internal || inEditor(e));

  const over = (e: DragEvent): void => {
    if (!ours(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (internal) return;
    e.dataTransfer!.dropEffect = 'copy';
    clearTimeout(timer);
    timer = setTimeout(hide, CUE_TIMEOUT_MS);
    cue(true);
  };
  const drop = (e: DragEvent): void => {
    hide();
    if (!ours(e)) return;
    e.preventDefault();
    e.stopPropagation();
    open([...e.dataTransfer!.files]);
  };
  // Crossing between elements names the one entered; leaving the window or cancelling names none.
  const leave = (e: DragEvent): void => {
    if (!e.relatedTarget) hide();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') hide();
  };
  const ended = (): void => {
    internal = false;
  };
  const start = (e: Event): void => {
    internal = true;
    // On the source too: if it is removed during the drag, `dragend` no longer reaches the window.
    e.target?.addEventListener('dragend', ended, { once: true });
  };

  const listeners = {
    dragstart: start,
    dragend: ended,
    pointermove: ended, // no pointer events arrive during a drag
    pointerdown: ended,
    dragenter: over,
    dragover: over,
    dragleave: leave,
    drop,
    keydown: key,
  } as unknown as Record<string, EventListener>; // each handler gets its own event type
  for (const [type, fn] of Object.entries(listeners)) win.addEventListener(type, fn, true);
  return () => {
    hide();
    for (const [type, fn] of Object.entries(listeners)) win.removeEventListener(type, fn, true);
  };
}

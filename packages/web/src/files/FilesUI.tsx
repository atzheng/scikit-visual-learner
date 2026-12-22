import { useEffect, useRef, useState } from 'react';
import { DATASETS } from '../course';
import './files.css';
import { useFiles } from './filesStore';
import { dismissOpened, openFiles, useOpened } from './openFiles';

/** Toolbar button that opens the file picker: code goes to the editor, CSVs to the data files. */
export function UploadButton() {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" onClick={() => input.current?.click()}>
        Open code or CSV
      </button>
      <input
        ref={input}
        type="file"
        accept=".py,.ipynb,.csv,text/csv,text/x-python"
        multiple
        hidden
        data-testid="upload-input"
        onChange={(e) => {
          void openFiles([...(e.target.files ?? [])]);
          e.target.value = ''; // the same file can be chosen again
        }}
      />
    </>
  );
}

/**
 * Drop code or CSV files onto the editor. The capture phase keeps both the browser (which would
 * navigate to the file) and CodeMirror (which would insert its text) from handling them. Other
 * drops (text) are left to the editor.
 */
export function useDropUpload(): void {
  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const inEditor = (e: DragEvent) => {
      const t = e.target;
      const el = t instanceof Element ? t : t instanceof Node ? t.parentElement : null;
      return !!el?.closest('#pane-editor');
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e) || !inEditor(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || !inEditor(e)) return;
      e.preventDefault();
      e.stopPropagation();
      void openFiles([...(e.dataTransfer?.files ?? [])]);
    };
    document.addEventListener('dragenter', over, true);
    document.addEventListener('dragover', over, true);
    document.addEventListener('drop', drop, true);
    return () => {
      document.removeEventListener('dragenter', over, true);
      document.removeEventListener('dragover', over, true);
      document.removeEventListener('drop', drop, true);
    };
  }, []);
}

/** Says which file replaced the code, how to get the old code back and how to find it after a reload. */
export function OpenedNotice() {
  const { name, overLink } = useOpened();
  const text = [
    name && `Opened ${name}. Undo (Ctrl+Z, or Cmd+Z on a Mac) brings the previous code back.`,
    overLink &&
      `This page came from a link, so ${overLink} is kept apart from your own code. After a reload, get it back with Menu, then “Restore changed link code”.`,
  ]
    .filter(Boolean)
    .join(' ');
  // The live region is mounted empty and filled a moment later, so screen readers announce it.
  const [shown, setShown] = useState('');
  useEffect(() => {
    if (!text) return setShown('');
    const t = window.setTimeout(() => setShown(text), 50);
    return () => window.clearTimeout(t);
  }, [text]);
  return (
    <div className={text ? 'banner' : 'banner-hidden'} data-testid="opened-notice">
      <span aria-hidden="true">ⓘ</span>
      <span className="banner-text" role="status">
        {shown}
      </span>
      {text && (
        <button type="button" onClick={dismissOpened}>
          Dismiss
        </button>
      )}
    </div>
  );
}

/** Course datasets and the student's files, with row counts, plus upload warnings. */
export function FileList() {
  const files = useFiles((s) => s.files);
  const notes = useFiles((s) => s.notes);
  const dismiss = useFiles((s) => s.dismissNotes);
  return (
    <>
      <details className="files">
        <summary>Data files ({DATASETS.length + files.length})</summary>
        <ul aria-label="Data files">
          {DATASETS.map((n) => (
            <li key={n}>
              <code>{n}</code> <span className="muted">course dataset</span>
            </li>
          ))}
          {files.map((f) => (
            <li key={f.name}>
              <code>{f.name}</code>{' '}
              <span className="muted">
                {f.rows.toLocaleString('en-US')} rows, {f.origin === 'link' ? 'from link' : 'yours'}
              </span>
            </li>
          ))}
        </ul>
        <p className="muted">
          Files stay in this browser. Read them with pd.read_csv(&quot;name.csv&quot;).
        </p>
      </details>
      {notes.length > 0 && (
        <div className="banner error" role="alert" data-testid="file-notes">
          <span aria-hidden="true">⚠</span>
          <span className="banner-text">
            {notes.map((n, i) => (
              <span key={i} className="file-note">
                {n.text}{' '}
              </span>
            ))}
          </span>
          <button type="button" onClick={dismiss}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

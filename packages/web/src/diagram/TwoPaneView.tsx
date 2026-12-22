import '@machines/render/theme.css';
import { describeStep, type EventLog, type GraphModel } from '@machines/log';
import {
  createElk,
  currentFocus,
  modulesIn,
  mountTwoPane,
  TWO_PANE_LEGEND_ITEMS,
  type TwoPaneController,
} from '@machines/render';
import elkWorkerUrl from 'elkjs/lib/elk-worker.min.js?url';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { DocsOpenerContext } from '../docs/opener';
import { useStore } from '../store';
import { SummaryText } from '../timeline/SummaryText';
import { clampStep, nodeForSite } from '../timeline/steps';
import './diagram.css';
import type { DiagramPaneProps } from './DiagramPane';
import { LegendPanel, useLegendOpen } from './LegendPanel';
import { diagramNotice, nothingToDraw } from './notice';
import { tooManyMessage } from './runBanner';
import { useDocs } from './shared';
import { canvasPoint, nearestWire } from './view';
import { bounds, clampZoom, reveal, stepZoom, zoomKey, type ZoomKey } from './zoom';
import { useZoomGestures, ZoomControls, type Aim } from './ZoomControls';

/** At most one re-mount per this long while a run streams. */
const REMOUNT_INTERVAL_MS = 500;
const MIN_STAGE_SCALE = 0.6;
/** Height the shelf keeps under the stage: its minimum (110 px) and the gap. */
const STAGE_RESERVE = 150;
const CUE_SLACK = 24;
const ANIMATION_SETTLE_MS = 400;
const WIDE = 800;
/** The stage's part of a wide pane (diagram.css: 5 to 2). */
const STAGE_SHARE = 5 / 7;
/** The shelf's padding, border and gutter around its widest card, and the gap to the stage. */
const SHELF_PAD = 48;
/** What the stage holds around its drawing: padding and the scroll bar's gutter; the summary and the line note. */
const STAGE_PAD_W = 26;
const STAGE_PAD_H = 90;

/**
 * The room the stage has at zoom 1, for the planner (svl-waq): from the pane, not from the stage as it is now, so
 * it does not change with the step (the summary wraps) or with the drawing itself. `WIDE` is the container query
 * of diagram.css: side by side, the stage gets `STAGE_SHARE`.
 */
function stagePane(host: HTMLElement, shelf: number): { w: number; h: number } | null {
  const w = host.clientWidth - 16;
  const h = host.clientHeight - 16;
  if (w <= 0 || h <= 0) return null;
  // the shelf is never narrower than its widest card (`fitStage`), so the stage gets the rest
  return w >= WIDE
    ? {
        w: Math.min(Math.round(w * STAGE_SHARE), w - shelf - SHELF_PAD) - STAGE_PAD_W,
        h: h - STAGE_PAD_H,
      }
    : { w: w - STAGE_PAD_W, h: h - STAGE_RESERVE - STAGE_PAD_H };
}

/**
 * The two-pane view: the object shelf and the current-line stage (`mountTwoPane`). The renderer takes a fixed
 * model, so a new model (a streamed update, a folding change) mounts a fresh controller and drops the old one.
 */
export function TwoPaneView({
  cursorSite = null,
  cursorOffset,
  onHoverEdge,
  onClickEdge,
  children,
}: DiagramPaneProps) {
  const log = useStore((s) => s.log);
  const model = useStore((s) => s.model);
  const running = useStore((s) => s.running);
  const step = useStore((s) => s.step);

  const hostRef = useRef<HTMLDivElement>(null);
  const ctlRef = useRef<TwoPaneController | null>(null);
  const elkRef = useRef<ReturnType<typeof createElk> | null>(null);
  const lastMount = useRef(0);
  const hover = useRef<string | null>(null);
  const pending = useRef<{ model: GraphModel; log: EventLog } | null>(null);
  const applied = useRef<{ mounted: unknown; step: number } | null>(null);
  const scale = useRef(1);
  const shelfWidth = useRef(0);
  /** svl-qad: the zoom the student chose; null: fitted. It lasts, over steps, lines and runs, until Fit. */
  const userZoom = useRef<number | null>(null);
  const [zoomLevel, setZoomLevel] = useState(1);
  /** The announcement; `n` counts presses, so that the same words are announced again. */
  const [zoomSaid, setZoomSaid] = useState({ n: 0, text: '' });
  const latest = useRef({ onHoverEdge, onClickEdge });
  latest.current = { onHoverEdge, onClickEdge };
  const { openDocs, docsPanel } = useDocs();
  const openDocsRef = useRef(openDocs);
  openDocsRef.current = openDocs;
  const toggleRef = useRef<(node: string, key: string) => void>(() => undefined);

  const [mounted, setMounted] = useState<{ model: GraphModel; log: EventLog } | null>(null);
  const [head, setHead] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ---- model -> (throttled) mount of a controller
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!model || !log) {
      ctlRef.current?.destroy();
      ctlRef.current = null;
      pending.current = null;
      setError(null);
      setMounted(null);
      setHead(null);
      return;
    }
    // the same model and log are already drawn (or on their way): `running` flipping must not mount a second root
    if (pending.current?.model === model && pending.current.log === log) return;
    pending.current = { model, log };
    let cancelled = false;
    const wait = useStore.getState().running
      ? Math.max(0, lastMount.current + REMOUNT_INTERVAL_MS - Date.now())
      : 0;
    const timer = setTimeout(() => {
      elkRef.current ??= createElk({ workerUrl: elkWorkerUrl });
      mountTwoPane(host, model, log, {
        onSelectNode: (id) => useStore.getState().selectNode(id),
        onOpenDocs: (t, nodeId) => openDocsRef.current(t, nodeId),
        elk: elkRef.current,
        open: useStore.getState().openChips,
        onToggleChip: (node, key) => toggleRef.current(node, key),
        pane: (shelfW) => {
          shelfWidth.current = shelfW;
          return stagePane(host, shelfW);
        },
      }).then(
        (ctl) => {
          if (cancelled) {
            ctl.destroy();
            if (pending.current?.model === model) pending.current = null;
            return;
          }
          lastMount.current = Date.now();
          ctlRef.current?.destroy();
          ctlRef.current = ctl;
          setError(null);
          // one live region for the step: the timeline's. The stage's own notes stay readable text.
          const sec = ctl.stageEl.parentElement;
          sec?.querySelector('.md-stage-notes')?.removeAttribute('aria-live');
          const h = host.ownerDocument.createElement('div');
          h.className = 'stage-head';
          sec?.prepend(h);
          setHead(h);
          ctl.setStep(clampStep(useStore.getState().step, model.steps.length));
          setMounted({ model, log });
        },
        (e: unknown) => {
          pending.current = null;
          if (!cancelled) setError(e instanceof Error ? e.message : String(e));
        },
      );
    }, wait);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (pending.current?.model === model && pending.current.log === log) pending.current = null;
    };
  }, [model, log]);
  useEffect(
    () => () => {
      ctlRef.current?.destroy();
      ctlRef.current = null;
    },
    [],
  );

  /**
   * Scale the stage canvas to fit its pane, by width and by height (floor 0.6, then the stage scrolls), or to
   * the student's zoom (svl-qad), and show a cue while content is still below the fold.
   */
  const fitStage = useCallback((opts?: { zoom?: boolean; focus?: boolean }) => {
    const ctl = ctlRef.current;
    const sec = ctl?.stageEl.parentElement;
    const root = sec?.parentElement;
    if (!ctl || !sec || !root) return;
    // `zoom: false` only refreshes the overflow cue. The zoom is set once per step, before the cards fly (the
    // controller calls this as `fit`, between placing them and measuring where they land) and not again
    // while they fly: a late re-fit would move everything a second time.
    if (opts?.zoom !== false) {
      const w = ctl.plan?.width ?? 0;
      const h = ctl.plan?.height ?? 0;
      delete sec.dataset.overflow; // measure without the cue itself, which adds height
      // stacked: the shelf keeps room under the stage; side by side the stage has the whole pane height
      const sideBySide = getComputedStyle(root).flexDirection === 'row';
      // the shelf never clips a card: side by side it is at least as wide as its widest card (the stage gives
      // way). Set before the stage's width is read: the first fit must not use the width the shelf is leaving.
      const shelfSec = root.querySelector<HTMLElement>('.md-shelf-sec');
      if (shelfSec) {
        let need = 0;
        if (sideBySide)
          for (const c of shelfSec.querySelectorAll<HTMLElement>('.md-slot:not([hidden]) .md-card'))
            need = Math.max(need, c.offsetWidth);
        // 20 is padding, border and slack; the scroll bar's gutter comes on top of it
        const bar = Math.max(0, shelfSec.offsetWidth - shelfSec.clientWidth - 2);
        shelfSec.style.minWidth = need ? `${need + 20 + bar}px` : '';
      }
      // what the stage holds besides the canvas: its top (summary, notes, padding) and bottom padding. Not
      // `scrollHeight`: a card sliding in from the shelf inflates it mid-animation.
      const overhead =
        ctl.stageEl.getBoundingClientRect().top -
        sec.getBoundingClientRect().top +
        sec.scrollTop +
        9;
      const kW = (sec.clientWidth - 18) / (w || 1);
      const reserve = sideBySide ? 0 : STAGE_RESERVE;
      const kH = (root.clientHeight - reserve - overhead - 2) / (h || 1);
      const chosen = userZoom.current;
      const k = chosen ?? (w > 0 ? Math.max(MIN_STAGE_SCALE, Math.min(1, kW, kH)) : 1);
      // CSS zoom, not a transform: the layout box shrinks with it, so the stage's height and scroll area follow
      // (and a transform would make the stage the containing block of the flying cards, which are fixed).
      ctl.stageEl.style.zoom = k === 1 ? '' : String(k);
      scale.current = k;
      setZoomLevel(k);
      // svl-17v: a line whose stage is still taller or wider than the pane keeps its current call in view,
      // not its top. Part of the fit, before the cards' landing places are measured, so the flight lands right.
      // Zoomed by the student (svl-qad), a line of one call does too: it may no longer fit.
      const plan = ctl.plan;
      const box = plan?.calls?.find((c) => c.current)?.rect ?? plan?.box ?? null;
      const f = !opts?.focus
        ? null
        : (currentFocus(plan) ??
          (chosen !== null && plan
            ? bounds([...plan.items.map((i) => i.rect), ...(box ? [box] : [])])
            : null));
      if (f) {
        const head = sec.querySelector<HTMLElement>('.stage-head')?.offsetHeight ?? 0;
        const at = ctl.stageEl.getBoundingClientRect();
        const secAt = sec.getBoundingClientRect();
        const base = at.top - secAt.top + sec.scrollTop;
        const baseX = at.left - secAt.left + sec.scrollLeft;
        // too big with its cards: the call's own box is what must be seen
        const across = box && f.w * k > sec.clientWidth - 24 ? box : f;
        const down = chosen !== null && box && f.h * k > sec.clientHeight - head ? box : f;
        if (sec.scrollHeight > sec.clientHeight)
          sec.scrollTop = reveal(
            sec.scrollTop,
            sec.clientHeight,
            base + down.y * k,
            base + (down.y + down.h) * k,
            head,
          );
        if (sec.scrollWidth > sec.clientWidth)
          sec.scrollLeft = reveal(
            sec.scrollLeft,
            sec.clientWidth,
            baseX + across.x * k,
            baseX + (across.x + across.w) * k,
          );
      }
    }
    // a few px of blank under the last card is not "more": the cue needs real hidden content
    if (
      sec.scrollHeight > sec.clientHeight + CUE_SLACK &&
      sec.scrollTop + sec.clientHeight < sec.scrollHeight - CUE_SLACK
    )
      sec.dataset.overflow = '';
    else delete sec.dataset.overflow;
  }, []);

  // ---- svl-44t: a temporary's chip opens into its card, and folds again
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  toggleRef.current = (node, key) => {
    const ctl = ctlRef.current;
    const sec = ctl?.stageEl.parentElement;
    if (!ctl || !sec) return;
    useStore.getState().toggleChip(node);
    const open = useStore.getState().openChips;
    // The zoom and the scroll stay, so that nothing is rescaled and what comes before the pressed card does not
    // move; then the pane scrolls just far enough to show the whole card (before its landing place is measured).
    const fit = () => {
      const card = ctl.card(key);
      if (!card) return;
      const r = card.getBoundingClientRect();
      const view = sec.getBoundingClientRect();
      const head = sec.querySelector<HTMLElement>('.stage-head')?.offsetHeight ?? 0;
      const y = r.top - view.top + sec.scrollTop;
      const x = r.left - view.left + sec.scrollLeft;
      sec.scrollTop = reveal(sec.scrollTop, sec.clientHeight, y, y + r.height, head);
      sec.scrollLeft = reveal(sec.scrollLeft, sec.clientWidth, x, x + r.width);
    };
    ctl.setOpen(open, { animate: true, fit });
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => fitStage({ zoom: false }), ANIMATION_SETTLE_MS);
  };
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  // ---- zoom (svl-qad): the drawing scales, the plan does not
  /** With nothing drawn there is no zooming: a level changed unseen would apply to the next run. */
  const canZoom = mounted !== null && !nothingToDraw(mounted.model, mounted.log);
  /** Zoom to `k` (null: fit again), keeping the drawing under `at` where it is; else the current call in view. */
  const zoomTo = useCallback(
    (k: number | null, at?: Aim) => {
      const ctl = ctlRef.current;
      const sec = ctl?.stageEl.parentElement;
      if (!ctl || !sec || !canZoom) return;
      // a card in flight was placed for the old zoom
      ctl.finish();
      const view = sec.getBoundingClientRect();
      // a pinch over the shelf has nothing of the drawing under it
      const over =
        at && at.x >= view.left && at.x <= view.right && at.y >= view.top && at.y <= view.bottom;
      const aim = over
        ? at
        : { x: view.left + sec.clientWidth / 2, y: view.top + sec.clientHeight / 2 };
      const p = canvasPoint(aim.x, aim.y, ctl.stageEl.getBoundingClientRect(), scale.current);
      userZoom.current = k === null ? null : clampZoom(k);
      fitStage();
      const now = ctl.stageEl.getBoundingClientRect();
      sec.scrollLeft += now.left + p.x * scale.current - aim.x;
      sec.scrollTop += now.top + p.y * scale.current - aim.y;
      // the wheel and a pinch aim at a place; the buttons and keys do not
      if (!at) fitStage({ focus: true });
    },
    [fitStage, canZoom],
  );
  const zoomCommand = (cmd: ZoomKey) => {
    if (!canZoom) return;
    zoomTo(cmd === 'fit' ? null : stepZoom(scale.current, cmd === 'in' ? 1 : -1));
    const text = `${cmd === 'fit' ? 'Diagram fitted, zoom' : 'Zoom'} ${Math.round(scale.current * 100)}%`;
    setZoomSaid((was) => ({ n: was.n + 1, text }));
  };
  useZoomGestures(hostRef, () => scale.current, zoomTo);
  /** +, - and 0 while the diagram or its toolbar has the keyboard; never in the editor, which is outside. */
  const onZoomKey = (e: ReactKeyboardEvent) => {
    const t = e.target;
    const cmd = zoomKey(e);
    if (!cmd || !mounted || !(t instanceof Element)) return;
    if (!t.closest('.twopane-host, .diagram-tools')) return;
    e.preventDefault();
    zoomCommand(cmd);
  };

  // ---- step -> the stage
  useEffect(() => {
    const ctl = ctlRef.current;
    if (!ctl || !mounted) return;
    const n = clampStep(step, mounted.model.steps.length);
    // animate only a real one-step move on the controller already showing the previous step: never a
    // remount, a view switch
    const prev = applied.current;
    const animate =
      prev !== null &&
      prev.mounted === mounted &&
      prev.step !== n &&
      useStore.getState().stepSingle;
    applied.current = { mounted, step: n };
    // the zoom for this step's stage is set inside setStep, before the cards' landing places are measured
    ctl.setStep(n, { animate, fit: () => fitStage({ focus: true }) });
    if (useStore.getState().stepSingle) useStore.setState({ stepSingle: false });
    hover.current = null;
    // the cue measures overflow, which is only true once the cards have landed (no zoom change here)
    const settle = setTimeout(() => fitStage({ zoom: false }), ANIMATION_SETTLE_MS);
    return () => clearTimeout(settle);
  }, [step, mounted, fitStage]);
  useEffect(() => {
    const sec = ctlRef.current?.stageEl.parentElement;
    if (!sec) return;
    const cue = (): void => fitStage({ zoom: false });
    sec.addEventListener('scroll', cue);
    return () => sec.removeEventListener('scroll', cue);
  }, [mounted, fitStage]);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // a resized pane is planned again (the layout folds to fit it); the zoom then follows
    let planned = stagePane(host, shelfWidth.current);
    const ro = new ResizeObserver(() => {
      const now = stagePane(host, shelfWidth.current);
      const ctl = ctlRef.current;
      const changed =
        now && planned && (Math.abs(now.w - planned.w) > 8 || Math.abs(now.h - planned.h) > 8);
      // kept until the next plan: a divider dragged slowly moves only a few px per event
      if (changed || !planned) planned = now;
      if (changed && ctl) ctl.setStep(ctl.step, { fit: () => fitStage({ focus: true }) });
      else fitStage();
    });
    ro.observe(host);
    // the summary sentence wraps to more or fewer lines as the step changes, which changes the room left
    if (head) ro.observe(head);
    return () => ro.disconnect();
  }, [fitStage, head]);

  // ---- editor cursor -> the box of the call under it (no scrolling, no focus: the student is typing)
  useEffect(() => {
    if (!mounted) return;
    const source = useStore.getState().runSource;
    const cursor =
      source !== null && cursorOffset !== undefined ? { source, offset: cursorOffset } : undefined;
    ctlRef.current?.hover(
      cursorSite === null
        ? null
        : nodeForSite(mounted.model, mounted.log, cursorSite, {
            step: clampStep(step, mounted.model.steps.length),
            ...(cursor ? { cursor } : {}),
          }),
    );
  }, [cursorSite, cursorOffset, step, mounted]);

  // ---- the legend. Escape closes it and focus returns to its button. It is last in line for Escape: while a
  // run is going Escape stops the run (App); with focus nowhere, a pinned preview or the attribute panel
  // closes first. With focus in the legend or on its button, it closes only the legend.
  const [legendOpen, setLegendOpen] = useLegendOpen();
  const legendButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!legendOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      const { running: busy, selection } = useStore.getState();
      if (e.key !== 'Escape' || busy) return;
      const focused =
        t === legendButton.current ||
        (t instanceof Element && t.closest('.diagram-legend') !== null);
      // Safari does not focus a clicked button: `body` counts when nothing else wants the key
      const free =
        t === document.body && !selection.edge && !document.querySelector('.inspect-panel');
      if (!focused && !free) return;
      e.stopPropagation();
      setLegendOpen(false);
      legendButton.current?.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [legendOpen, setLegendOpen]);
  // the legend takes height from the diagram: keep the current call in view
  useEffect(() => fitStage({ focus: true }), [legendOpen, fitStage]);

  // ---- hover and click on a wire of the stage (the wires svg takes no pointer events: hit-test its plan)
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !mounted) return;
    const wireAt = (e: PointerEvent | MouseEvent): string | null => {
      const ctl = ctlRef.current;
      if (!ctl || !(e.target instanceof Element) || e.target.closest('.md-card, .md-chipcard'))
        return null;
      const r = ctl.stageEl.getBoundingClientRect();
      const p = canvasPoint(e.clientX, e.clientY, r, scale.current);
      return nearestWire(ctl.plan, p.x, p.y)?.edge ?? null;
    };
    const setHover = (id: string | null, e: PointerEvent | MouseEvent) => {
      if (id === hover.current) return;
      const ctl = ctlRef.current;
      const g = (i: string | null) =>
        i ? ctl?.stageEl.querySelector(`[data-edge="${CSS.escape(i)}"]`) : null;
      g(hover.current)?.classList.remove('md-hover');
      hover.current = id;
      g(id)?.classList.add('md-hover');
      if (ctl) ctl.stageEl.style.cursor = id ? 'pointer' : '';
      latest.current.onHoverEdge?.(id, new DOMPoint(e.clientX, e.clientY));
    };
    const onMove = (e: PointerEvent) => setHover(wireAt(e), e);
    const onLeave = (e: PointerEvent) => setHover(null, e);
    const onClick = (e: MouseEvent) => {
      const id = wireAt(e);
      if (!id) return;
      useStore.setState({ selection: { edge: id, pinned: true } });
      latest.current.onClickEdge?.(id);
    };
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerleave', onLeave);
    host.addEventListener('click', onClick);
    return () => {
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('click', onClick);
    };
  }, [mounted]);

  const summary = useMemo(
    () =>
      mounted
        ? describeStep(mounted.model, mounted.log, clampStep(step, mounted.model.steps.length))
        : [],
    [mounted, step],
  );
  const modules = useMemo(() => (mounted ? modulesIn(mounted.model, mounted.log) : []), [mounted]);
  const truncated = model?.truncated;
  const notice = diagramNotice({
    running,
    mounted: mounted !== null,
    visible: mounted !== null && !nothingToDraw(mounted.model, mounted.log),
    failed: error !== null,
    model,
    nothing: model !== null && log !== null && nothingToDraw(model, log),
  });
  return (
    <section className="diagram-pane" aria-label="Diagram" onKeyDown={onZoomKey}>
      <div className="diagram-tools">
        <button
          type="button"
          ref={legendButton}
          className="legend-toggle"
          aria-expanded={legendOpen}
          aria-controls={legendOpen ? 'diagram-legend' : undefined}
          onClick={() => setLegendOpen(!legendOpen)}
          title="Show or hide the legend that explains the shapes and lines"
        >
          Legend
        </button>
        <ZoomControls
          level={zoomLevel}
          said={zoomSaid}
          ready={canZoom}
          onOut={() => zoomCommand('out')}
          onIn={() => zoomCommand('in')}
          onFit={() => zoomCommand('fit')}
        />
        {running && (
          <span className="run-status" role="status">
            <span className="spinner" aria-hidden="true" />
            <span className="run-text">Running…</span>
          </span>
        )}
      </div>
      {legendOpen && <LegendPanel items={TWO_PANE_LEGEND_ITEMS} modules={modules} />}
      {truncated && (
        <p className="banner" role="status" data-testid="too-many">
          <span aria-hidden="true">⚠ </span>
          {tooManyMessage(truncated)}
        </p>
      )}
      {error && (
        <p className="banner error" role="alert">
          <span aria-hidden="true">⚠ </span>
          The diagram could not be laid out: {error}
        </p>
      )}
      <div className="diagram-body twopane-body">
        <div className="twopane-host" ref={hostRef} data-testid="twopane">
          {notice === 'before' && (
            <p className="diagram-empty muted">Run your code to see its diagram here.</p>
          )}
          {notice === 'waiting' && (
            <p className="diagram-empty muted">Waiting for the first call…</p>
          )}
          {notice === 'drawing' && (
            <p className="diagram-empty muted" data-testid="drawing">
              Drawing the diagram…
            </p>
          )}
          {notice === 'nothing' && (
            <p className="diagram-empty muted" data-testid="nothing-to-draw">
              The run made no library calls to draw. Call something from numpy, pandas or
              scikit-learn.
            </p>
          )}
        </div>
        <DocsOpenerContext.Provider value={openDocs}>{children}</DocsOpenerContext.Provider>
        {docsPanel}
      </div>
      {head &&
        createPortal(
          <p className="step-summary" data-testid="step-summary">
            <SummaryText parts={summary} />
          </p>,
          head,
        )}
    </section>
  );
}

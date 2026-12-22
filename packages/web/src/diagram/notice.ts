/**
 * The diagram pane's centred message (pure). It describes the run, not the drawing: layout lags the model,
 * so a drawing of an earlier, still empty, model says nothing about what the run made (svl-4c4).
 */
import { shelfAt, type EventLog, type GraphModel } from '@machines/log';

export type Notice = 'before' | 'waiting' | 'drawing' | 'nothing' | null;

export function diagramNotice(s: {
  running: boolean;
  /** Is any model mounted yet, even an empty one? */
  mounted: boolean;
  /** Does the mounted drawing show anything? */
  visible: boolean;
  /** The layout threw: its banner says so. */
  failed: boolean;
  /** The run's newest model (null before a run and before its first update). */
  model: GraphModel | null;
  /** Does `model` really give the view nothing to draw? */
  nothing: boolean;
}): Notice {
  if (s.running) return s.mounted ? null : 'waiting';
  if (!s.model) return 'before';
  if (s.nothing) return 'nothing';
  // a finished run still being laid out (the pane shows this only after a moment: diagram.css)
  return s.visible || s.failed ? null : 'drawing';
}

/**
 * No step shows anything. Every step has a box on the stage, so that is a run without steps whose end state
 * has no card either: `x = 5` leaves a card, `x = 5; x = []` leaves none.
 */
export function nothingToDraw(model: GraphModel, log: EventLog): boolean {
  return model.steps.length === 0 && shelfAt(model, 0, log).length === 0;
}

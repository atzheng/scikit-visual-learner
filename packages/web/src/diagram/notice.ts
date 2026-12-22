/**
 * The diagram pane's centred message (pure). It describes the run, not the drawing: layout lags the model,
 * so a drawing of an earlier, still empty, model says nothing about what the run made (svl-4c4).
 */
import { shelfOrder, type EventLog, type GraphModel } from '@machines/log';

export type Notice = 'before' | 'waiting' | 'nothing' | null;

export function diagramNotice(s: {
  running: boolean;
  /** Is any model drawn yet? */
  drawn: boolean;
  /** The run's newest model (null before a run and before its first update). */
  model: GraphModel | null;
  /** Does `model` really give the view nothing to draw? */
  nothing: boolean;
}): Notice {
  if (s.running) return s.drawn ? null : 'waiting';
  if (!s.model) return 'before';
  // a finished run whose drawing is still being laid out shows no message at all
  return s.nothing ? 'nothing' : null;
}

/** No boxes and, in the two-pane view, no value cards on the shelf either (`x = 5` draws a card). */
export function nothingToDraw(model: GraphModel, log: EventLog): boolean {
  return model.nodes.length === 0 && shelfOrder(model, log).length === 0;
}

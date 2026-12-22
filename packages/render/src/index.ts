import { LOG_PACKAGE } from '@machines/log';

/** Placeholder: ELK layout and SVG renderer (CONTRACTS.md section 1). */
export const RENDER_PACKAGE = '@machines/render';
export const RENDER_DEPENDS_ON = LOG_PACKAGE;

export {
  layout,
  buildElkGraph,
  buildElk,
  createElk,
  defaultMeasure,
  FONT_MONO,
  FONT_NAME,
  placeLabels,
  typeText,
  tierFor,
  longEdgeLoad,
  M as LAYOUT_METRICS,
} from './layout';
export type { Laid, LaidLabel, LaidNode, LaidPort, LayoutOptions, Measure } from './layout';
export { modulesIn } from './modules';
export { mount } from './mount';
export type { DiagramController, MountOptions } from './mount';
export type { MethodDocTarget, MethodEntry, PortView } from './svg';
export {
  createLegend,
  createLegendList,
  createModuleLegend,
  LEGEND_ITEMS,
  TWO_PANE_LEGEND_ITEMS,
} from './legend';
export {
  attrRowsFor,
  edgeLabelsFor,
  badgeText,
  buildSvg,
  applyState,
  changedAttrs,
  wrapText,
  instanceRowModels,
  dataRowModels,
  hiddenMethods,
  moreMethodsFor,
  attrDocTarget,
  methodDocTarget,
  nodeDocTarget,
  portViews,
  setMoreOpen,
  labelAnchor,
  roundedPath,
  statusOf,
  summaryLabel,
} from './svg';
export {
  mountTwoPane,
  planStage,
  planLine,
  currentFocus,
  MAX_CARD_ROWS,
  planMoves,
  cardKey,
  valueLine,
  CARD_PAD,
  MOVE_MS,
} from './twopane';
export type {
  BoxSize,
  CardInfo,
  CardMove,
  SetStepOptions,
  PlanItem,
  PlanWire,
  Rect,
  Size,
  StagePlan,
  TwoPaneController,
  TwoPaneOptions,
} from './twopane';

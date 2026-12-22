export const LOG_PACKAGE = '@machines/log';

export type * from './types';
export type * from './messages';
export { createAssembler } from './assemble';
export type { Assembler } from './assemble';
export { validateLog } from './validate';
export { buildGraph, chipBoxes, MAX_NODES, withChipBoxes } from './graph';
export type {
  GraphModel,
  GNode,
  NodeBase,
  CallNode,
  InstanceNode,
  InstanceVersion,
  VersionKind,
  ExprNode,
  StoreNode,
  SourceNode,
  ImportNode,
  DefNode,
  Port,
  Execution,
  GEdge,
} from './graph';
export { stateAt, eventLabel, stepOfEvent, attrsAround } from './timeline';
export type { StepState } from './timeline';
export { stageAt, shelfOrder, shelfAt, lineStageAt, lineEnd } from './stage';
export type {
  LineCall,
  LineObject,
  LineStageModel,
  StageModel,
  StageParticipant,
  StageRole,
  StageValue,
  ShelfEntry,
  ShelfSlot,
} from './stage';
export { valueCards, valueCardFor, valueNames } from './valuecards';
export type { ValueCard, ValueName } from './valuecards';
export { attrRows, reprTruncated, sameValue } from './attrs';
export type { AttrRow } from './attrs';
export { describeStep, summaryText } from './describe';
export type { SummaryPart } from './describe';

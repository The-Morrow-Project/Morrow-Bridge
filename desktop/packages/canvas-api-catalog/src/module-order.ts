/**
 * Module placement by intent. This module is the public name for Morrow's one
 * placement contract: a caller names a neighbour or an end, never a raw Canvas
 * position, and a saved move is accepted only when the whole module order still
 * holds it.
 *
 * The implementation lives in `readback-plan.ts` beside the readback that uses
 * it. The extension's readback planner is generated from that file one module
 * at a time under a fixed generated-file list, so a separate source module
 * could not be shipped inside the browser bundle. Keeping one copy here, rather
 * than a second hand-synced copy, keeps the planner and the verifier on one
 * rule. This file is the stable import for tests and for the Stage 4 planner.
 */
export {
  MODULE_ITEMS_MOVED_REASON,
  derivePlacementIntent,
  moduleOrder,
  resolvePlacement,
  verifyPlacement,
} from "./readback-plan.js";
export type {
  ModuleOrderEntry,
  ModulePlacementIntent,
  ModulePlacementVerification,
} from "./readback-plan.js";

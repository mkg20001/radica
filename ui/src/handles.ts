// Radica Handles (@handle): unique, human-readable identifiers registered in the shared Freenet "handles" log.
// Re-exports shared two-tier handle folding and validation helpers from `../../shared/handles.js`.

export {
  RESERVED_HANDLES,
  HANDLE_ISSUERS,
  normalizeHandle,
  isValidHandle,
  formatHandle,
  foldHandles,
  planHandleAttestations,
  type HandleAttestBody,
  type HandleFoldResult,
  type HandleAttestState,
  type PlanHandleAttestationsOptions,
  type PlanHandleAttestationsResult,
} from "../../shared/handles.js";

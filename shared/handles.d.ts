import type { LogEntry } from "../ui/src/logfold.ts";

export interface HandleAttestBody {
  type: "handle_attest";
  owner: string;
  handle: string;
  claim_ts: number;
  claim_sig: string;
  observed_at: number;
}

export interface HandleFoldResult {
  byHandle: Map<string, string>;
  byPubkey: Map<string, string>;
  attested: Set<string>;
}

export interface HandleAttestState {
  bootstrapped: boolean;
  firstSeen: Record<string, number>;
}

export interface PlanHandleAttestationsOptions {
  entries: LogEntry[] | Record<string, LogEntry> | null | undefined;
  attesterPk: string;
  issuers?: string | readonly string[] | Iterable<string>;
  state?: Partial<HandleAttestState> | null;
  now?: number;
}

export interface PlanHandleAttestationsResult {
  toPublish: HandleAttestBody[];
  nextState: HandleAttestState;
}

export declare const HANDLE_ISSUERS: readonly string[];
export declare const RESERVED_HANDLES: Set<string>;

export declare function normalizeHandle(input: string | null | undefined): string | null;
export declare function isValidHandle(input: string | null | undefined): boolean;
export declare function formatHandle(handle: string | null | undefined): string;

export declare function foldHandles(
  entries: LogEntry[] | Record<string, LogEntry> | null | undefined,
  issuers?: string | readonly string[] | Iterable<string>,
): HandleFoldResult;

export declare function planHandleAttestations(opts: PlanHandleAttestationsOptions): PlanHandleAttestationsResult;

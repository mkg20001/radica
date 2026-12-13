// What a failed contract request's error says. Pure: no network, so tests run without a node.
//
// freenet-stdlib 0.4.0 matches a node Error reply to pending requests by the contract key it names; when the key it names
// has nothing pending (a duplicate reply, a request already answered), it rejects every request in flight on the socket
// with that error. So an error can name another contract than the request it rejected: that request did not fail.

/** The node's ways of saying a contract is not there: a NotFound response, or an Error reply for a contract it lacks. */
export const MISSING_RE = /not found|missing contract/i;

const B58 = "1-9A-HJ-NP-Za-km-z";
/** A base58 contract instance id (32 bytes: 32 to 44 characters), standing alone (not part of a longer base58 run). */
const KEY_RE = new RegExp(`(?<![${B58}])[${B58}]{32,44}(?![${B58}])`, "g");

const textOf = (e: unknown): string =>
  e instanceof Error ? e.message : typeof e === "string" ? e : String((e as { cause?: unknown } | null)?.cause ?? e);

/** True when the error says the contract is missing (not published, or not on this node). Check `crossRejected` first:
 *  another contract's "missing contract" error can reject this request too. */
export function isMissing(e: unknown): boolean {
  return MISSING_RE.test(textOf(e));
}

/** Every contract key the error names, in order. */
function keysIn(e: unknown): string[] {
  return textOf(e).match(KEY_RE) ?? [];
}

/** The first contract key (base58 instance id) the error names, or null when it names none. */
export function namedContract(e: unknown): string | null {
  return keysIn(e)[0] ?? null;
}

/** True when the error names a contract and not `instanceId`: it was another request's error, this one never got an
 *  answer and should be asked again. */
export function crossRejected(e: unknown, instanceId: string): boolean {
  const keys = keysIn(e);
  return keys.length > 0 && !keys.includes(instanceId);
}

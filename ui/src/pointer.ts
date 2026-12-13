// freenet-migrate pointer records (River's and Delta's FREENET.md): a frozen contract keyed by `author key || app id`
// whose state names an app's current code hash, signed by the app's author. Delta resolves its site contract through
// one; fedlink publishes its meta contract's address through one (`pointerKey(bridgeHex, "fedlink.meta")`).
import * as ed from "@noble/ed25519";
import type { ContractKey } from "@freenetorg/freenet-stdlib";
import { keyOf, type Floor } from "./contractKey.ts";
import { bytesToHex, hexToBytes } from "./crypto.ts";

/** The pointer contract's frozen code hash (8wnAPaSRY1oYZCz723fdwK6BgzL6q8ozP3buVovXnt6v), the same as River's. */
export const POINTER_CODE = "760a3ca41c6309112f1ddbff032fde9b6429c8fb0ad6f5a2bcb7184508ee300b";

/** The pointer contract's parameters: the author's Ed25519 key (32 bytes) followed by the app id in UTF-8. */
export const pointerParams = (authorHex: string, appId: string): Uint8Array =>
  new Uint8Array([...hexToBytes(authorHex), ...new TextEncoder().encode(appId)]);

/** The pointer contract of an author's app id. */
export const pointerKey = (authorHex: string, appId: string): ContractKey => keyOf(POINTER_CODE, pointerParams(authorHex, appId));

/** A pointer record: version (u32 BE) || code hash || Ed25519 signature by the author over
 *  `freenet-pointer/state-v1 || params || version || code hash`. Null when it is not one signed by that author. */
export async function verifyPointer(state: Uint8Array, authorHex: string, appId: string): Promise<Floor | null> {
  if (state.length !== 100) return null;
  const version = new DataView(state.buffer, state.byteOffset).getUint32(0);
  if (version === 0) return null;
  const msg = new Uint8Array([...new TextEncoder().encode("freenet-pointer/state-v1"), ...pointerParams(authorHex, appId), ...state.slice(0, 36)]);
  const ok = await ed.verifyAsync(state.slice(36), msg, hexToBytes(authorHex), { zip215: false }).catch(() => false);
  return ok ? { version, codeHash: bytesToHex(state.slice(4, 36)) } : null;
}

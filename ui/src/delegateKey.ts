// Delegate keys and the identity delegate's parameters (TASK-093), apart from delegate.ts so `node --test` can load
// them (delegate.ts imports the wasm through Vite's `?url`). Pure.
import { blake3 } from "@noble/hashes/blake3.js";
import { testnetInstance } from "./testnetConfig.ts";

/** Freenet's delegate key for code hash `hash` and `params`: blake3(hash ‖ params) (freenet-stdlib
 *  `delegate_interface.rs` `generate_id`; the node recomputes it from the registered code and parameters). Empty params
 *  give blake3(hash), the key Radica's identity delegate has always had. */
export function delegateKeyFor(hash: Uint8Array, params: Uint8Array): Uint8Array {
  return blake3.create().update(hash).update(params).digest();
}

/** The identity delegate's parameters: none (the one delegate every Radica page on a node shares) unless this is a
 *  second app on a testnet node, which gets its own delegate instance, so its app key and Viso session stay apart from
 *  the first app's. `instance` defaults to `testnetInstance()`, always null in a normal build. */
export function identityParams(instance: string | null = testnetInstance()): Uint8Array {
  return instance ? new TextEncoder().encode(`radica-testnet-instance:${instance}`) : new Uint8Array(0);
}

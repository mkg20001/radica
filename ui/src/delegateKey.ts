// Delegate keys, the identity delegate's parameters and the requests to a page-registered delegate (TASK-093), apart
// from delegate.ts so `node --test` can load them (delegate.ts imports the wasm through Vite's `?url`). Pure.
import { DelegateRequest } from "@freenetorg/freenet-stdlib";
import { ApplicationMessageT } from "@freenetorg/freenet-stdlib/common";
import {
  ApplicationMessagesT, DelegateCodeT, DelegateContainerT, DelegateKeyT, DelegateRequestType, DelegateType,
  InboundDelegateMsgT, InboundDelegateMsgType, RegisterDelegateT, WasmDelegateV1T,
} from "@freenetorg/freenet-stdlib/client-request";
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

// The request bodies sent to a WASM delegate the page registers itself (identity, ante). Every request to one delegate
// instance must carry the parameters it was registered with: the node recomputes the key from the code hash and the
// request's parameters and refuses a mismatch ("parameters do not match the delegate key").
const asBytes = (b: Uint8Array): number[] => b as unknown as number[];

/** A registered delegate instance: its key and the parameters it was registered with. */
export interface DelegateInstance { key: DelegateKeyT; params: Uint8Array }

/** The instance for code hash `hash` and `params`. */
export function delegateInstance(hash: Uint8Array, params: Uint8Array): DelegateInstance {
  return { key: new DelegateKeyT(asBytes(delegateKeyFor(hash, params)), asBytes(hash)), params };
}

/** RegisterDelegate for `code` (hashing to `inst.key`'s code hash) with `inst.params`. The node ignores cipher and nonce. */
export function registerRequest(code: Uint8Array, inst: DelegateInstance): DelegateRequest {
  const hash = new Uint8Array(inst.key.codeHash as unknown as ArrayLike<number>);
  const wasm = new WasmDelegateV1T(asBytes(inst.params), new DelegateCodeT(asBytes(code), asBytes(hash)), inst.key);
  return new DelegateRequest(DelegateRequestType.RegisterDelegate,
    new RegisterDelegateT(new DelegateContainerT(DelegateType.WasmDelegateV1, wasm), asBytes(new Uint8Array(32)), asBytes(new Uint8Array(24))));
}

/** One application message to `inst`, with the parameters it was registered with. */
export function applicationMessageRequest(inst: DelegateInstance, payload: Uint8Array): DelegateRequest {
  const msg = new InboundDelegateMsgT(InboundDelegateMsgType.common_ApplicationMessage, new ApplicationMessageT(asBytes(payload), [], false));
  return new DelegateRequest(DelegateRequestType.ApplicationMessages, new ApplicationMessagesT(inst.key, asBytes(inst.params), [msg]));
}

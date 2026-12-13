// The mock Viso's sign-in handoff (TASK-093), as Radica's `whoiam.ts` `startSignIn` asks and `finishSignIn` checks it.
// Request: `?connect=v1&challenge=wd1.<app pub>.<nonce>&return=<url>&base=<url>[&key=v1&epk=<hex>&kek=<b64u>]`.
// Answer: `<return>?pk=<persona>&challenge=<c'>&ts=<ms>&sig=<hex>[#esk=<sealed app key>]`, or `<return>?viso=denied`.
// Pure apart from `answer`'s sealing randomness; no network.
import * as ed from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { connectMessage } from "../../../shared/protocol.js";
import { personaPubkey, type Persona } from "../personas.ts";
import { sealEsk } from "./seal.ts";

if (!ed.etc.sha512Sync) ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

export interface HandoffRequest {
  challenge: string;
  /** Radica's one-time X25519 key (`key=v1`): the challenge's nonce */
  epk?: string;
  /** Radica's ML-KEM-768 key, base64url (`kek`): a v2 seal */
  kek?: string;
  /** where the answer goes (Radica's `linkBase()`) */
  ret: string;
  /** what Radica asks to have signed (its `canonicalBase()`) */
  base: string;
}

const CHALLENGE_RE = /^wd1\.[0-9a-f]{64}\.[0-9a-f]+$/;

const httpUrl = (s: string | null): URL | null => {
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
};

/** Read Viso's sign-in request from `search` (`location.search`); `host` is the mock's own `host:port`. The answer goes
 *  back only to a Radica on the same node. `base` is Radica's canonical base, whose host is the fixed default node
 *  (`127.0.0.1:7509`, `whoiam.ts` `canonicalBase`) on every node, so only its scheme and loopback host are checked. */
export function parseRequest(search: string, host: string): HandoffRequest | Error {
  const q = new URLSearchParams(search);
  if (q.get("connect") !== "v1") return new Error("Not a sign-in request: open this page from Radica's Identity panel (Sign in with Viso).");
  const challenge = q.get("challenge") ?? "";
  if (!CHALLENGE_RE.test(challenge)) return new Error("The sign-in request has a malformed challenge.");
  const ret = httpUrl(q.get("return"));
  if (!ret || ret.host !== host) return new Error("The sign-in request wants the answer sent to another site; refusing.");
  if (ret.search || ret.hash) return new Error("The sign-in request's return address carries a query or fragment.");
  const base = httpUrl(q.get("base"));
  if (!base || (base.hostname !== "127.0.0.1" && base.hostname !== "localhost")) return new Error("The sign-in request has a malformed base address.");
  const req: HandoffRequest = { challenge, ret: ret.href, base: q.get("base")! };
  if (q.get("key") === "v1") {
    const epk = q.get("epk") ?? "";
    if (!/^[0-9a-f]{64}$/.test(epk) || challenge.split(".")[2] !== epk) return new Error("The sign-in request's one-time key does not match its challenge.");
    req.epk = epk;
    const kek = q.get("kek");
    if (kek) {
      if (!/^[A-Za-z0-9_-]+$/.test(kek)) return new Error("The sign-in request's ML-KEM key is malformed.");
      req.kek = kek;
    }
  }
  return req;
}

/** The app key the mock hands a persona for one app (by its return path): its own fixed derivation, not real Viso's. */
export const mockAppKey = (personaSeed: string, retPath: string): string =>
  bytesToHex(sha256(new TextEncoder().encode(`radica-testnet-viso-mock/app-key/v1|${personaSeed}|${retPath}`)));

/** What the persona signs as `base`: Radica's canonical base when its path is the return path (as Viso does), else the
 *  return address itself. */
export function signedBase(req: HandoffRequest): string {
  try {
    return new URL(req.base).pathname === new URL(req.ret).pathname ? req.base : req.ret;
  } catch {
    return req.ret;
  }
}

/** The answer URL for `persona` at time `now` (ms). With `epk`, the challenge names the handed app key and `#esk=` carries
 *  it sealed; without, the challenge is Radica's own and nothing is handed over. */
export async function answer(req: HandoffRequest, persona: Persona, now: number): Promise<string> {
  const pk = personaPubkey(persona.seed);
  let challenge = req.challenge;
  let esk = "";
  if (req.epk) {
    const appKey = mockAppKey(persona.seed, new URL(req.ret).pathname);
    challenge = `wd1.${bytesToHex(ed.getPublicKey(ed.etc.hexToBytes(appKey)))}.${req.epk}`;
    esk = await sealEsk(appKey, req.epk, req.kek, challenge);
  }
  const ts = Math.floor(now);
  const sig = bytesToHex(ed.sign(connectMessage(ed.etc.hexToBytes(pk), signedBase(req), challenge, ts), ed.etc.hexToBytes(persona.seed)));
  const u = new URL(req.ret);
  u.search = new URLSearchParams({ pk, challenge, ts: String(ts), sig }).toString();
  u.hash = esk ? `esk=${esk}` : "";
  return u.href;
}

/** The "Deny" answer. */
export function denied(req: HandoffRequest): string {
  const u = new URL(req.ret);
  u.search = "viso=denied";
  u.hash = "";
  return u.href;
}

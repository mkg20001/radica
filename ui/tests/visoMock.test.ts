// Run with: npm test
// TASK-093 test-4: the testnet's mock Viso (ui/testnet/viso-mock/handoff.ts, seal.ts) answers the sign-in exactly as
// Radica's whoiam.ts / visoSeal.ts check it: sealed app key opens, the persona's proof verifies, Deny is understood.
import test from "node:test";
import assert from "node:assert/strict";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { answer, denied, mockAppKey, parseRequest, signedBase, type HandoffRequest } from "../testnet/viso-mock/handoff.ts";
import { fromB64u, sealEsk, toB64u } from "../testnet/viso-mock/seal.ts";
import { PERSONAS, personaById, personaPubkey } from "../testnet/personas.ts";
import { newEpk, openEsk } from "../src/visoSeal.ts";
import { verifyProof } from "../src/whoiam.ts";

if (!ed.etc.sha512Sync) ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const KEY = "Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw";
const MOCK = "127.0.0.1:7510";
const RET = `http://${MOCK}/v1/contract/web/${KEY}/`; // Radica's linkBase() on the testnet
const BASE = `http://127.0.0.1:7509/v1/contract/web/${KEY}/`; // Radica's canonicalBase() (fixed host)
const APP_PUB = "ab".repeat(32); // the app key Radica names in its own challenge
const alice = personaById("alice")!;
const bob = personaById("bob")!;
const pubOf = (seedHex: string) => bytesToHex(ed.getPublicKey(ed.etc.hexToBytes(seedHex)));

/** A request as whoiam.ts startSignIn builds it (`key=v1` with a fresh hybrid epk), plus what Radica keeps. */
function request(extra: Record<string, string> = {}, { kek = true } = {}) {
  const epk = newEpk();
  const challenge = `wd1.${APP_PUB}.${epk.pub}`;
  const q = new URLSearchParams({ connect: "v1", challenge, return: RET, base: BASE, key: "v1", epk: epk.pub, ...(kek ? { kek: epk.kek } : {}), ...extra });
  return { search: `?${q}`, epk, challenge };
}

const parsed = (search: string) => {
  const r = parseRequest(search, MOCK);
  if (r instanceof Error) throw r;
  return r;
};

test("sealEsk → openEsk round trip, v2 hybrid (kek sent)", async () => {
  const epk = newEpk();
  const appKey = "11".repeat(32);
  const challenge = `wd1.${"cd".repeat(32)}.${epk.pub}`;
  const esk = await sealEsk(appKey, epk.pub, epk.kek, challenge);
  assert.match(esk, /^v2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(await openEsk(esk, epk.priv, challenge), appKey);
  // fresh ephemeral key every seal
  assert.notEqual(await sealEsk(appKey, epk.pub, epk.kek, challenge), esk);
});

test("sealEsk → openEsk round trip, v1 legacy (no kek, 64-hex priv)", async () => {
  const priv = x25519.utils.randomSecretKey();
  const pub = bytesToHex(x25519.getPublicKey(priv));
  const appKey = "22".repeat(32);
  const challenge = `wd1.${"cd".repeat(32)}.${pub}`;
  const esk = await sealEsk(appKey, pub, undefined, challenge);
  assert.match(esk, /^[0-9a-f]{64}\.[0-9a-f]{96}$/);
  assert.equal(await openEsk(esk, bytesToHex(priv), challenge), appKey);
});

test("sealEsk: a different challenge, or another receiver key, is refused by openEsk", async () => {
  const epk = newEpk();
  const challenge = `wd1.${"cd".repeat(32)}.${epk.pub}`;
  const v2 = await sealEsk("33".repeat(32), epk.pub, epk.kek, challenge);
  await assert.rejects(openEsk(v2, epk.priv, `wd1.${"ce".repeat(32)}.${epk.pub}`)); // AAD mismatch
  const other = newEpk();
  await assert.rejects(openEsk(v2, other.priv, challenge)); // challenge does not end in our epk
  await assert.rejects(openEsk(v2, other.priv, `wd1.${"cd".repeat(32)}.${other.pub}`)); // wrong keys
  const priv = x25519.utils.randomSecretKey();
  const pub = bytesToHex(x25519.getPublicKey(priv));
  const v1 = await sealEsk("33".repeat(32), pub, undefined, `wd1.x.${pub}`);
  await assert.rejects(openEsk(v1, bytesToHex(priv), `wd1.y.${pub}`));
});

test("sealEsk: malformed inputs throw", async () => {
  const epk = newEpk();
  await assert.rejects(sealEsk("11".repeat(31), epk.pub, epk.kek, "c"), /app key must be 32 bytes/);
  await assert.rejects(sealEsk("11".repeat(32), "zz".repeat(32), epk.kek, "c"), /epk must be 32 bytes/);
  await assert.rejects(sealEsk("11".repeat(32), epk.pub, "not/base64url", "c"), /base64url/);
  assert.deepEqual(fromB64u(toB64u(new Uint8Array([0, 250, 251, 252, 255]))), new Uint8Array([0, 250, 251, 252, 255]));
});

test("parseRequest: a request as startSignIn builds it", () => {
  const { search, epk, challenge } = request();
  assert.deepEqual(parsed(search), { challenge, ret: RET, base: BASE, epk: epk.pub, kek: epk.kek });
  // without key=v1: only the challenge, no key handed over
  const q = new URLSearchParams({ connect: "v1", challenge: `wd1.${APP_PUB}.0123abcd`, return: RET, base: BASE });
  assert.deepEqual(parsed(`?${q}`), { challenge: `wd1.${APP_PUB}.0123abcd`, ret: RET, base: BASE });
  // localhost on the same port is another host string: refused (the answer must go back to the same origin)
  assert.ok(parseRequest(`?${new URLSearchParams({ connect: "v1", challenge, return: RET.replace("127.0.0.1", "localhost"), base: BASE })}`, MOCK) instanceof Error);
});

test("parseRequest: refusals", () => {
  const { search } = request();
  const q = () => new URLSearchParams(search);
  const refuse = (mut: (p: URLSearchParams) => void, re: RegExp) => {
    const p = q();
    mut(p);
    const r = parseRequest(`?${p}`, MOCK);
    assert.ok(r instanceof Error, p.toString());
    assert.match((r as Error).message, re);
  };
  refuse((p) => p.delete("connect"), /Not a sign-in request/);
  refuse((p) => p.set("connect", "v2"), /Not a sign-in request/);
  refuse((p) => p.set("challenge", "wd2.x.y"), /malformed challenge/);
  refuse((p) => p.set("challenge", `wd1.${"ab".repeat(31)}.00`), /malformed challenge/);
  refuse((p) => p.set("challenge", `wd1.${"AB".repeat(32)}.00`), /malformed challenge/);
  refuse((p) => p.delete("challenge"), /malformed challenge/);
  refuse((p) => p.set("return", `http://evil.example/v1/contract/web/${KEY}/`), /another site/);
  refuse((p) => p.set("return", `http://127.0.0.1:7509/v1/contract/web/${KEY}/`), /another site/); // the real node
  refuse((p) => p.set("return", `https://${MOCK}/v1/contract/web/${KEY}/`), /another site/);
  refuse((p) => p.set("return", "javascript:alert(1)"), /another site/);
  refuse((p) => p.delete("return"), /another site/);
  refuse((p) => p.set("return", `${RET}?x=1`), /query or fragment/);
  refuse((p) => p.set("return", `${RET}#x`), /query or fragment/);
  refuse((p) => p.set("base", "https://127.0.0.1:7509/"), /malformed base/);
  refuse((p) => p.set("base", "http://evil.example/"), /malformed base/);
  refuse((p) => p.delete("base"), /malformed base/);
  refuse((p) => p.set("epk", "00".repeat(32)), /one-time key does not match/);
  refuse((p) => p.delete("epk"), /one-time key does not match/);
  refuse((p) => p.set("kek", "a+b/"), /ML-KEM key is malformed/);
});

test("answer (key=v1, v2 seal): Radica's checks pass", async () => {
  const { search, epk, challenge } = request();
  const req = parsed(search);
  const now = Date.now();
  const url = new URL(await answer(req, alice, now));
  assert.equal(`${url.origin}${url.pathname}`, RET);
  const q = url.searchParams;
  const pk = q.get("pk")!;
  const c2 = q.get("challenge")!;
  const ts = Number(q.get("ts"));
  assert.equal(pk, personaPubkey(alice.seed));
  // the challenge names the handed app key and keeps Radica's nonce (= epk)
  const [tag, mid, nonce] = c2.split(".");
  assert.equal(tag, "wd1");
  assert.equal(mid, pubOf(mockAppKey(alice.seed, new URL(RET).pathname)));
  assert.equal(nonce, challenge.split(".")[2]);
  assert.equal(nonce, epk.pub);
  // ts fresh (whoiam.ts LINK_MAX_AGE_MS is 10 min)
  assert.equal(ts, now);
  assert.ok(Math.abs(Date.now() - ts) < 10 * 60 * 1000);
  // the persona's signature over Radica's canonical base verifies as finishSignIn checks it
  assert.equal(await verifyProof({ pk, sig: q.get("sig")!, ts, challenge: c2, base: BASE }), true);
  assert.equal(await verifyProof({ pk: personaPubkey(bob.seed), sig: q.get("sig")!, ts, challenge: c2, base: BASE }), false);
  assert.equal(await verifyProof({ pk, sig: q.get("sig")!, ts: ts + 1, challenge: c2, base: BASE }), false);
  // the sealed key opens with what Radica kept and is the app key the challenge names
  assert.match(url.hash, /^#esk=v2\./);
  const handed = await openEsk(url.hash.slice("#esk=".length), epk.priv, c2);
  assert.equal(handed, mockAppKey(alice.seed, new URL(RET).pathname));
  assert.equal(pubOf(handed), mid);
});

test("answer: v1 seal without kek; no key handed without key=v1", async () => {
  const { search, epk } = request({}, { kek: false });
  const url = new URL(await answer(parsed(search), bob, Date.now()));
  assert.match(url.hash, /^#esk=[0-9a-f]{64}\.[0-9a-f]{96}$/);
  // v1 needs the 64-hex X25519 private part of the v2 priv
  const xPriv = epk.priv.split(".")[1];
  assert.equal(await openEsk(url.hash.slice(5), xPriv, url.searchParams.get("challenge")!), mockAppKey(bob.seed, new URL(RET).pathname));

  const plain = `wd1.${APP_PUB}.0123abcd`;
  const u2 = new URL(await answer(parsed(`?${new URLSearchParams({ connect: "v1", challenge: plain, return: RET, base: BASE })}`), bob, Date.now()));
  assert.equal(u2.hash, "");
  assert.equal(u2.searchParams.get("challenge"), plain);
  assert.equal(await verifyProof({ pk: u2.searchParams.get("pk")!, sig: u2.searchParams.get("sig")!, ts: Number(u2.searchParams.get("ts")), challenge: plain, base: BASE }), true);
});

test("mockAppKey: deterministic per persona and app path; signedBase follows Viso's rule", () => {
  assert.equal(mockAppKey(alice.seed, "/a/"), mockAppKey(alice.seed, "/a/"));
  assert.notEqual(mockAppKey(alice.seed, "/a/"), mockAppKey(alice.seed, "/b/"));
  assert.notEqual(mockAppKey(alice.seed, "/a/"), mockAppKey(bob.seed, "/a/"));
  assert.match(mockAppKey(alice.seed, "/a/"), /^[0-9a-f]{64}$/);
  const r: HandoffRequest = { challenge: "c", ret: RET, base: BASE };
  assert.equal(signedBase(r), BASE); // same path: the canonical base
  assert.equal(signedBase({ ...r, base: "http://127.0.0.1:7509/other/" }), RET); // else the return address
  assert.equal(signedBase({ ...r, base: "not a url" }), RET);
});

test("answer: every persona gets a distinct, verifying identity", async () => {
  const pks = new Set<string>();
  for (const p of PERSONAS) {
    const { search } = request();
    const u = new URL(await answer(parsed(search), p, Date.now()));
    const q = u.searchParams;
    pks.add(q.get("pk")!);
    assert.ok(await verifyProof({ pk: q.get("pk")!, sig: q.get("sig")!, ts: Number(q.get("ts")), challenge: q.get("challenge")!, base: BASE }), p.id);
  }
  assert.equal(pks.size, PERSONAS.length);
});

test("denied: return address with viso=denied, nothing else", () => {
  const req = parsed(request().search);
  const u = new URL(denied(req));
  assert.equal(u.href, `${RET}?viso=denied`);
  assert.equal(u.hash, "");
});

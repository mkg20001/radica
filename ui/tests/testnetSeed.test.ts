// Run with: npm test
// TASK-093 test-3: the testnet's test personas and seed plan (ui/testnet/personas.ts, seedPlan.ts): fixed seeds,
// consistent references, and demo texts that pass Radica's own on-device text checks.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";
import {
  ACTIONS,
  COMMUNITY,
  PERSONAS,
  SEED_VERSION,
  allSeedTexts,
  communityId,
  personaById,
  personaPubkey,
  personaSeed,
} from "../testnet/personas.ts";
import { phase1, phase2, phase2Targets, validatePersonas, type SeedAction } from "../testnet/seedPlan.ts";
import { analyzeTextContent, personalDataIn } from "../src/moderation.ts";
import { isValidHandle, RESERVED_HANDLES } from "../src/handles.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Fake ids for every phase-1 post, as the orchestrator collects them. */
const POST_IDS = Object.fromEntries(ACTIONS.posts.filter((p) => !p.community).map((p) => [p.key, `id-${p.key}`]));

test("personas: four fixed personas, alice and bob PoH-attested", () => {
  assert.equal(SEED_VERSION, 1);
  assert.deepEqual(PERSONAS.map((p) => p.id), ["alice", "bob", "carol", "dave"]);
  assert.deepEqual(PERSONAS.filter((p) => p.poh).map((p) => p.id), ["alice", "bob"]);
  for (const p of PERSONAS) {
    assert.ok(p.name.includes("(testnet)"), `${p.id} name marks the testnet`);
    assert.ok(p.bio.trim().length > 0);
    assert.equal(personaById(p.id), p);
  }
  assert.equal(personaById("mallory"), undefined);
  assert.equal(personaById(""), undefined);
});

test("personas: seeds are sha256(\"radica-testnet-persona:\" + id), pinned for alice and bob", () => {
  assert.equal(personaSeed("alice"), "030b5c24da0110abb3b3e2fd56ef51c1bb3fd7e0443ca59d637fdaed11141f9a");
  assert.equal(personaSeed("bob"), "1b65797577847b742daf9cd04d7a08834411647d27d8e381d3c36da427d0c99a");
  for (const p of PERSONAS) assert.equal(p.seed, sha(`radica-testnet-persona:${p.id}`));
  assert.equal(new Set(PERSONAS.map((p) => p.seed)).size, PERSONAS.length);
});

test("personas: personaPubkey is the ed25519 public key of the seed, distinct per persona", () => {
  const pks = PERSONAS.map((p) => personaPubkey(p.seed));
  for (const [i, p] of PERSONAS.entries()) {
    assert.match(pks[i], /^[0-9a-f]{64}$/);
    assert.equal(pks[i], Buffer.from(ed.getPublicKey(Buffer.from(p.seed, "hex"))).toString("hex"));
  }
  assert.equal(new Set(pks).size, pks.length);
  assert.equal(personaPubkey(personaSeed("alice")), pks[0]); // reproducible
});

test("validatePersonas: the shipped data is consistent", () => {
  assert.deepEqual(validatePersonas(), []);
  for (const p of PERSONAS) assert.ok(isValidHandle(p.id) && !RESERVED_HANDLES.has(p.id), `@${p.id} is a claimable handle`);
});

test("community: id as createCommunity makes it; creator and members are personas", () => {
  assert.equal(communityId(COMMUNITY.slug), "c_testnet_lounge");
  assert.ok(personaById(COMMUNITY.creator));
  for (const m of COMMUNITY.members) assert.ok(personaById(m) && m !== COMMUNITY.creator);
});

test("phase1: profile, hello, own feed posts, PoH only when attested, community only for its creator", () => {
  for (const p of PERSONAS) {
    const a = phase1(p.id);
    assert.deepEqual(a[0], { kind: "profile", name: p.name, bio: p.bio });
    assert.deepEqual(a[1], { kind: "hello", name: p.name });
    assert.deepEqual(a[2], { kind: "handle", handle: p.id }, `${p.id} claims @${p.id}`);
    const posts = a.filter((x) => x.kind === "post").map((x) => (x as { key: string }).key);
    assert.deepEqual(posts, ACTIONS.posts.filter((x) => x.author === p.id && !x.community).map((x) => x.key));
    assert.equal(a.some((x) => x.kind === "poh"), p.poh, `${p.id} poh`);
    assert.equal(a.some((x) => x.kind === "community"), p.id === COMMUNITY.creator, `${p.id} community`);
    // phase 1 needs nothing from the others
    assert.ok(!a.some((x) => ["follow", "join", "comment", "like", "community-post"].includes(x.kind)));
  }
  const c = phase1("alice").find((x) => x.kind === "community") as Extract<SeedAction, { kind: "community" }>;
  assert.deepEqual(c, { kind: "community", slug: "testnet_lounge", id: "c_testnet_lounge", name: COMMUNITY.name, description: COMMUNITY.description });
  assert.ok(!phase1("bob").some((x) => x.kind === "post" && (x as { key: string }).key === "bob-2"), "the community post waits for phase 2");
  assert.throws(() => phase1("mallory"), /unknown persona mallory/);
});

test("phase2: follows, join, community post, comments and likes reference only defined personas and phase-1 posts", () => {
  const ids = new Set(PERSONAS.map((p) => p.id));
  const all: SeedAction[] = [];
  for (const p of PERSONAS) {
    const a = phase2(p.id, POST_IDS);
    all.push(...a);
    for (const x of a) {
      if (x.kind === "follow") assert.ok(ids.has(x.target) && x.target !== p.id);
      if (x.kind === "join" || x.kind === "community-post") assert.equal(x.id, "c_testnet_lounge");
      if (x.kind === "comment" || x.kind === "like") {
        assert.equal(x.postId, POST_IDS[x.post], `${x.post} id from phase 1`);
        assert.equal(x.postAuthor, ACTIONS.posts.find((q) => q.key === x.post)!.author);
      }
    }
    assert.equal(a.some((x) => x.kind === "join"), COMMUNITY.members.includes(p.id));
  }
  assert.equal(all.filter((x) => x.kind === "follow").length, ACTIONS.follows.length);
  assert.equal(all.filter((x) => x.kind === "comment").length, ACTIONS.comments.length);
  assert.equal(all.filter((x) => x.kind === "like").length, ACTIONS.likes.length);
  assert.deepEqual(all.filter((x) => x.kind === "community-post").map((x) => (x as { key: string }).key), ["bob-2"]);
  // the planned social graph
  assert.deepEqual(phase2("dave", POST_IDS).map((x) => x.kind), ["follow", "like"]);
  assert.deepEqual(phase2Targets().sort(), ["alice-1", "bob-1"]);
  for (const k of phase2Targets()) assert.ok(k in POST_IDS, `${k} is a phase-1 post`);
});

test("phase2: a missing phase-1 id or unknown persona fails loudly instead of liking nothing", () => {
  const { "alice-1": _, ...withoutAlice1 } = POST_IDS;
  assert.throws(() => phase2("bob", withoutAlice1), /no id for post alice-1/);
  assert.throws(() => phase2("bob", {}), /no id for post/);
  assert.doesNotThrow(() => phase2("dave", { "alice-1": "x" })); // dave only needs alice-1
  assert.throws(() => phase2("mallory", POST_IDS), /unknown persona mallory/);
});

test("seed texts: no personal data, no flagged language (Radica's own checks pass on the demo data)", () => {
  const texts = allSeedTexts();
  assert.equal(texts.length, PERSONAS.length * 2 + 2 + ACTIONS.posts.length + ACTIONS.comments.length);
  for (const t of texts) {
    assert.deepEqual(personalDataIn(t), [], t);
    const r = analyzeTextContent(t);
    assert.equal(r.isToxic, false, t);
    assert.equal(r.containsPII, false, t);
    assert.deepEqual(r.warnings, [], t);
  }
});

test("seed texts: the checks used above do catch personal data (guard against a vacuous pass)", () => {
  assert.ok(personalDataIn("mail me at alice@example.com").length > 0);
  assert.equal(analyzeTextContent("call me on +1 415 555 0134").containsPII, true);
});

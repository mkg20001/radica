import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeHandle,
  isValidHandle,
  formatHandle,
  foldHandles,
  planHandleAttestations,
  HANDLE_ISSUERS,
  RESERVED_HANDLES,
} from "../src/handles.ts";
import { MAX_LOG_SKEW_MS } from "../../shared/protocol.js";
import { stateSlot, stateSlotFor, compactLog, type LogEntry } from "../src/logfold.ts";

const A = "11".repeat(32);
const B = "22".repeat(32);
const C = "33".repeat(32);
const D = "44".repeat(32);
const ORACLE = HANDLE_ISSUERS[1];
const ORACLE_BACKUP = HANDLE_ISSUERS[0];

function entry(author: string, id: string, ts: number, body: object, sig = "sig_" + id): LogEntry {
  return {
    author,
    id,
    ts,
    body: JSON.stringify(body),
    sig,
  };
}

test("handles: normalizeHandle handles prefixes, spaces, case, length and regex", () => {
  assert.equal(normalizeHandle("alice"), "alice");
  assert.equal(normalizeHandle("@alice"), "alice");
  assert.equal(normalizeHandle("  @Alice_99  "), "alice_99");
  assert.equal(normalizeHandle("bob_the_builder"), "bob_the_builder");

  // Invalid: too short
  assert.equal(normalizeHandle("al"), null);
  assert.equal(normalizeHandle("@a"), null);

  // Invalid: too long (> 20 chars)
  assert.equal(normalizeHandle("a".repeat(21)), null);
  assert.equal(normalizeHandle("a".repeat(20)), "a".repeat(20));

  // Invalid characters
  assert.equal(normalizeHandle("alice-bob"), null);
  assert.equal(normalizeHandle("alice.bob"), null);
  assert.equal(normalizeHandle("alice!"), null);
  assert.equal(normalizeHandle("alice space"), null);

  // Reserved handles
  assert.equal(normalizeHandle("radica"), null);
  assert.equal(normalizeHandle("@ADMIN"), null);
  assert.equal(normalizeHandle("system"), null);
  assert.equal(normalizeHandle("freenet"), null);
  assert.equal(normalizeHandle("viso"), null);
});

test("handles: isValidHandle & formatHandle helpers", () => {
  assert.equal(isValidHandle("charlie"), true);
  assert.equal(isValidHandle("@charlie"), true);
  assert.equal(isValidHandle("no"), false);
  assert.equal(isValidHandle("radica"), false);

  assert.equal(formatHandle("charlie"), "@charlie");
  assert.equal(formatHandle("@charlie"), "@charlie");
  assert.equal(formatHandle("invalid!"), "");
  assert.equal(formatHandle(null), "");
});

test("handles: first claim takes the handle, later conflicting claim is rejected", () => {
  const entries: LogEntry[] = [
    entry(A, "1", 100, { type: "handle_claim", handle: "alice" }),
    entry(B, "2", 200, { type: "handle_claim", handle: "alice" }),
  ];

  const { byHandle, byPubkey } = foldHandles(entries);
  assert.equal(byHandle.get("alice"), A);
  assert.equal(byPubkey.get(A), "alice");
  assert.equal(byPubkey.get(B), undefined);
});

test("handles: author can change handle, freeing old handle for others", () => {
  const entries: LogEntry[] = [
    entry(A, "1", 100, { type: "handle_claim", handle: "alice" }),
    entry(B, "2", 200, { type: "handle_claim", handle: "alice" }), // Rejected (A still owns it)
    entry(A, "3", 300, { type: "handle_claim", handle: "alicia" }), // A moves to alicia
    entry(B, "4", 400, { type: "handle_claim", handle: "alice" }), // B can now claim alice!
  ];

  const { byHandle, byPubkey } = foldHandles(entries);
  assert.equal(byHandle.get("alicia"), A);
  assert.equal(byPubkey.get(A), "alicia");
  assert.equal(byHandle.get("alice"), B);
  assert.equal(byPubkey.get(B), "alice");
});

test("handles: author can release handle explicitly", () => {
  const entries: LogEntry[] = [
    entry(A, "1", 100, { type: "handle_claim", handle: "crypto_queen" }),
    entry(B, "2", 200, { type: "handle_claim", handle: "crypto_queen" }), // Rejected
    entry(A, "3", 300, { type: "handle_release" }), // A releases
    entry(C, "4", 400, { type: "handle_claim", handle: "crypto_queen" }), // C claims
  ];

  const { byHandle, byPubkey } = foldHandles(entries);
  assert.equal(byHandle.get("crypto_queen"), C);
  assert.equal(byPubkey.get(A), undefined);
  assert.equal(byPubkey.get(C), "crypto_queen");
});

test("handles: deterministic tie-break when timestamps are identical", () => {
  // Same ts 100: author A ("11"...) comes before B ("22"...)
  const entries: LogEntry[] = [
    entry(B, "b", 100, { type: "handle_claim", handle: "legend" }),
    entry(A, "a", 100, { type: "handle_claim", handle: "legend" }),
  ];

  const { byHandle } = foldHandles(entries);
  assert.equal(byHandle.get("legend"), A);
});

test("handles: ignores invalid authors, malformed json or empty claims", () => {
  const entries: LogEntry[] = [
    { author: "shortkey", id: "1", ts: 10, body: `{"type":"handle_claim","handle":"valid"}`, sig: "s" },
    entry(A, "2", 20, { type: "unknown" }),
    { author: A, id: "3", ts: 30, body: "not json", sig: "s" },
    entry(A, "4", 40, { type: "handle_claim", handle: "bad!char" }),
    entry(B, "5", 50, { type: "handle_claim", handle: "cool_user" }),
  ];

  const { byHandle, byPubkey } = foldHandles(entries);
  assert.equal(byHandle.size, 1);
  assert.equal(byHandle.get("cool_user"), B);
  assert.equal(byPubkey.get(B), "cool_user");
});

test("handles: Tier 1 oracle attestation from HANDLE_ISSUERS[1] defeats back-dated ts=1 hijack", () => {
  const entries: LogEntry[] = [
    entry(B, "att_hijack", 1, { type: "handle_claim", handle: "alice" }, "sig_hijack"),
    entry(A, "a_claim", 1_700_000_000_000, { type: "handle_claim", handle: "alice" }, "sig_alice"),
    entry(ORACLE, "att_a", 1_700_000_005_000, {
      type: "handle_attest",
      owner: A,
      handle: "alice",
      claim_ts: 1_700_000_000_000,
      claim_sig: "sig_alice",
      observed_at: 1_700_000_005_000,
    }),
    entry(C, "c_claim", 2_000_000_000_000, { type: "handle_claim", handle: "bob" }, "sig_bob"),
  ];

  for (const order of [entries, [...entries].reverse()]) {
    const { byHandle, byPubkey, attested } = foldHandles(order);
    assert.equal(byHandle.get("alice"), A);
    assert.equal(byPubkey.get(A), "alice");
    assert.equal(byPubkey.get(B), undefined);
    assert.equal(attested.has("alice"), true);
    // Tier 2 unattested claim still resolves without interfering with Tier 1
    assert.equal(byHandle.get("bob"), C);
    assert.equal(byPubkey.get(C), "bob");
    assert.equal(attested.has("bob"), false);
  }
});

test("handles: multiple active attestations resolve deterministically by observed_at and tie-breakers", () => {
  // 1) Earlier observed_at beats earlier claim_ts and smaller owner pubkey
  const byObserved = foldHandles([
    entry(A, "c_a", 1, { type: "handle_claim", handle: "shared" }, "sig_a"),
    entry(B, "c_b", 500_000, { type: "handle_claim", handle: "shared" }, "sig_b"),
    entry(ORACLE, "att_a", 2_000, {
      type: "handle_attest",
      owner: A,
      handle: "shared",
      claim_ts: 1,
      claim_sig: "sig_a",
      observed_at: 2_000,
    }),
    entry(ORACLE, "att_b", 1_000, {
      type: "handle_attest",
      owner: B,
      handle: "shared",
      claim_ts: 500_000,
      claim_sig: "sig_b",
      observed_at: 1_000,
    }),
  ]);
  assert.equal(byObserved.byHandle.get("shared"), B);
  assert.equal(byObserved.byPubkey.get(A), undefined);

  // 2) Equal observed_at: smaller claim_ts wins even when owner is lexicographically larger
  const byClaimTs = foldHandles([
    entry(A, "c_a", 4_500, { type: "handle_claim", handle: "shared" }, "sig_a"),
    entry(B, "c_b", 4_000, { type: "handle_claim", handle: "shared" }, "sig_b"),
    entry(ORACLE, "att_a", 5_000, {
      type: "handle_attest",
      owner: A,
      handle: "shared",
      claim_ts: 4_500,
      claim_sig: "sig_a",
      observed_at: 5_000,
    }),
    entry(ORACLE, "att_b", 5_000, {
      type: "handle_attest",
      owner: B,
      handle: "shared",
      claim_ts: 4_000,
      claim_sig: "sig_b",
      observed_at: 5_000,
    }),
  ]);
  assert.equal(byClaimTs.byHandle.get("shared"), B);

  // 3) Equal observed_at and claim_ts: lexicographically smaller owner wins (A < B)
  const byOwner = foldHandles([
    entry(B, "c_b", 4_500, { type: "handle_claim", handle: "shared" }, "sig_b"),
    entry(A, "c_a", 4_500, { type: "handle_claim", handle: "shared" }, "sig_a"),
    entry(ORACLE, "att_b", 5_000, {
      type: "handle_attest",
      owner: B,
      handle: "shared",
      claim_ts: 4_500,
      claim_sig: "sig_b",
      observed_at: 5_000,
    }),
    entry(ORACLE, "att_a", 5_000, {
      type: "handle_attest",
      owner: A,
      handle: "shared",
      claim_ts: 4_500,
      claim_sig: "sig_a",
      observed_at: 5_000,
    }),
  ]);
  assert.equal(byOwner.byHandle.get("shared"), A);

  // 4) Multiple issuers and same-ts slot updates (entryId / entrySig) resolve identically regardless of input order
  const multiIssuer: LogEntry[] = [
    entry(A, "c_a", 1_000, { type: "handle_claim", handle: "shared" }, "sig_a"),
    entry(B, "c_b", 1_000, { type: "handle_claim", handle: "shared" }, "sig_b"),
    entry(ORACLE_BACKUP, "att_1", 5_000, {
      type: "handle_attest",
      owner: B,
      handle: "shared",
      claim_ts: 1_000,
      claim_sig: "sig_b",
      observed_at: 5_000,
    }, "sig_1"),
    entry(ORACLE, "att_1", 5_000, {
      type: "handle_attest",
      owner: A,
      handle: "shared",
      claim_ts: 1_000,
      claim_sig: "sig_a",
      observed_at: 5_000,
    }, "sig_1"),
    // Same ts and issuer for A, later entryId/entrySig replaces earlier slot to clear A's attestation
    entry(ORACLE, "att_1", 5_000, {
      type: "handle_attest",
      owner: A,
      handle: "",
      claim_ts: 0,
      claim_sig: "",
      observed_at: 5_000,
    }, "sig_2"),
  ];
  assert.equal(foldHandles(multiIssuer).byHandle.get("shared"), B);
  assert.equal(foldHandles([...multiIssuer].reverse()).byHandle.get("shared"), B);
});

test("handles: untrusted issuer handle_attest is ignored", () => {
  const entries: LogEntry[] = [
    entry(A, "a_claim", 100, { type: "handle_claim", handle: "alice" }, "sig_a"),
    entry(B, "b_claim", 200, { type: "handle_claim", handle: "alice" }, "sig_b"),
    // C is not in HANDLE_ISSUERS
    entry(C, "fake_attest", 50, {
      type: "handle_attest",
      owner: B,
      handle: "alice",
      claim_ts: 200,
      claim_sig: "sig_b",
      observed_at: 1,
    }),
  ];

  const folded = foldHandles(entries);
  assert.equal(folded.byHandle.get("alice"), A);
  assert.equal(folded.byPubkey.get(B), undefined);
  assert.equal(folded.attested.has("alice"), false);

  // Empty trusted issuers list ignores even HANDLE_ISSUERS attestations
  const noIssuers = foldHandles(
    [
      entry(B, "b_hijack", 1, { type: "handle_claim", handle: "alice" }, "sig_b"),
      entry(A, "a_claim", 100, { type: "handle_claim", handle: "alice" }, "sig_a"),
      entry(ORACLE, "att_a", 200, {
        type: "handle_attest",
        owner: A,
        handle: "alice",
        claim_ts: 100,
        claim_sig: "sig_a",
        observed_at: 200,
      }),
    ],
    [],
  );
  assert.equal(noIssuers.byHandle.get("alice"), B);
  assert.equal(noIssuers.attested.has("alice"), false);
});

test("handles: owner renaming or handle_release immediately frees handle before oracle update", () => {
  // Rename frees @alice immediately
  const renamedOnly: LogEntry[] = [
    entry(A, "1", 100, { type: "handle_claim", handle: "alice" }, "sig_a1"),
    entry(ORACLE, "att_a", 110, {
      type: "handle_attest",
      owner: A,
      handle: "alice",
      claim_ts: 100,
      claim_sig: "sig_a1",
      observed_at: 110,
    }),
    entry(A, "2", 200, { type: "handle_claim", handle: "alicia" }, "sig_a2"),
  ];
  const afterRename = foldHandles(renamedOnly);
  assert.equal(afterRename.byHandle.get("alice"), undefined);
  assert.equal(afterRename.byHandle.get("alicia"), A);
  assert.equal(afterRename.byPubkey.get(A), "alicia");
  assert.equal(afterRename.attested.has("alice"), false);

  // Another user can claim @alice immediately without waiting for oracle
  const claimedAfterRename = foldHandles([
    ...renamedOnly,
    entry(B, "3", 250, { type: "handle_claim", handle: "alice" }, "sig_b1"),
  ]);
  assert.equal(claimedAfterRename.byHandle.get("alice"), B);
  assert.equal(claimedAfterRename.byPubkey.get(B), "alice");
  assert.equal(claimedAfterRename.byHandle.get("alicia"), A);

  // Explicit handle_release frees @alice immediately
  const releasedOnly: LogEntry[] = [
    entry(A, "1", 100, { type: "handle_claim", handle: "alice" }, "sig_a1"),
    entry(ORACLE, "att_a", 110, {
      type: "handle_attest",
      owner: A,
      handle: "alice",
      claim_ts: 100,
      claim_sig: "sig_a1",
      observed_at: 110,
    }),
    entry(A, "2", 200, { type: "handle_release" }, "sig_rel"),
  ];
  const afterRelease = foldHandles(releasedOnly);
  assert.equal(afterRelease.byHandle.get("alice"), undefined);
  assert.equal(afterRelease.byPubkey.get(A), undefined);
  assert.equal(afterRelease.attested.has("alice"), false);

  const claimedAfterRelease = foldHandles([
    ...releasedOnly,
    entry(B, "3", 250, { type: "handle_claim", handle: "alice" }, "sig_b1"),
  ]);
  assert.equal(claimedAfterRelease.byHandle.get("alice"), B);
  assert.equal(claimedAfterRelease.byPubkey.get(B), "alice");
});

test("handles: replay defense prevents stale claim_sig attestation from displacing new attested owner", () => {
  const entries: LogEntry[] = [
    // Alice claims @alice with S1 and gets attested at t=110
    entry(A, "a1", 100, { type: "handle_claim", handle: "alice" }, "S1"),
    entry(ORACLE, "att_a1", 110, {
      type: "handle_attest",
      owner: A,
      handle: "alice",
      claim_ts: 100,
      claim_sig: "S1",
      observed_at: 110,
    }),
    // Alice releases
    entry(A, "a_rel", 200, { type: "handle_release" }, "S_rel"),
    // Bob claims @alice and gets attested at t=310
    entry(B, "b1", 300, { type: "handle_claim", handle: "alice" }, "SB"),
    entry(ORACLE, "att_b1", 310, {
      type: "handle_attest",
      owner: B,
      handle: "alice",
      claim_ts: 300,
      claim_sig: "SB",
      observed_at: 310,
    }),
    // Alice later re-claims @alice with a new signature S2 !== S1 (no clearing slot for att_a1 present)
    entry(A, "a2", 400, { type: "handle_claim", handle: "alice" }, "S2"),
  ];

  const folded = foldHandles(entries);
  assert.equal(folded.byHandle.get("alice"), B);
  assert.equal(folded.byPubkey.get(B), "alice");
  assert.equal(folded.byPubkey.get(A), undefined);
  assert.equal(folded.attested.has("alice"), true);
});

test("handles: planHandleAttestations bootstrap trusts historical claim.ts ordering and sets bootstrapped", () => {
  const now = 500_000_000;
  const entries: LogEntry[] = [
    entry(A, "a1", 20_000, { type: "handle_claim", handle: "alice" }, "sig_a"),
    entry(B, "b1", 10_000, { type: "handle_claim", handle: "alice" }, "sig_b"),
    entry(C, "c1", now + 5_000, { type: "handle_claim", handle: "carol" }, "sig_c"),
    // Past MAX_LOG_SKEW_MS future limit -> ignored
    entry(D, "d1", now + MAX_LOG_SKEW_MS + 1, { type: "handle_claim", handle: "dave" }, "sig_d"),
  ];

  const plan = planHandleAttestations({
    entries,
    attesterPk: ORACLE,
    state: undefined,
    now,
  });

  assert.equal(plan.nextState.bootstrapped, true);
  assert.deepEqual(plan.toPublish, [
    {
      type: "handle_attest",
      owner: B,
      handle: "alice",
      claim_ts: 10_000,
      claim_sig: "sig_b",
      observed_at: 10_000,
    },
    {
      type: "handle_attest",
      owner: C,
      handle: "carol",
      claim_ts: now + 5_000,
      claim_sig: "sig_c",
      observed_at: now,
    },
  ]);
  assert.deepEqual(plan.nextState.firstSeen, {
    [`${B}:sig_b`]: 10_000,
    [`${A}:sig_a`]: 20_000,
    [`${C}:sig_c`]: now,
  });
});

test("handles: planHandleAttestations post-bootstrap defeats ts=1 hijack in same poll and attests late-unclaimed", () => {
  const now = 1_700_000_000_000;
  const entries: LogEntry[] = [
    // Attacker uses smaller pubkey A and back-dated ts = 1 in the same poll as honest user B (now - 5_000)
    entry(A, "hijack", 1, { type: "handle_claim", handle: "alice" }, "sig_hijack"),
    entry(B, "honest", now - 5_000, { type: "handle_claim", handle: "alice" }, "sig_honest"),
    // Unclaimed handle claimed with ts = 1 still gets attested with observed_at = now
    entry(C, "late", 1, { type: "handle_claim", handle: "lonely" }, "sig_late"),
  ];

  const plan = planHandleAttestations({
    entries,
    attesterPk: ORACLE,
    state: { bootstrapped: true, firstSeen: {} },
    now,
  });

  assert.equal(plan.nextState.bootstrapped, true);
  assert.deepEqual(plan.toPublish, [
    {
      type: "handle_attest",
      owner: B,
      handle: "alice",
      claim_ts: now - 5_000,
      claim_sig: "sig_honest",
      observed_at: now,
    },
    {
      type: "handle_attest",
      owner: C,
      handle: "lonely",
      claim_ts: 1,
      claim_sig: "sig_late",
      observed_at: now,
    },
  ]);

  // Next poll: once B's attestation is in the log, a later ts=1 claim cannot displace B
  const later = now + 30_000;
  const afterAttestEntries: LogEntry[] = [
    entry(B, "honest", now - 5_000, { type: "handle_claim", handle: "alice" }, "sig_honest"),
    entry(ORACLE, "att_b", now + 100, plan.toPublish[0], "sig_att_b"),
    entry(C, "late", 1, { type: "handle_claim", handle: "lonely" }, "sig_late"),
    entry(ORACLE, "att_c", now + 100, plan.toPublish[1], "sig_att_c"),
    entry(D, "hijack2", 1, { type: "handle_claim", handle: "alice" }, "sig_hijack2"),
  ];
  const poll2 = planHandleAttestations({
    entries: afterAttestEntries,
    attesterPk: ORACLE,
    state: plan.nextState,
    now: later,
  });
  assert.deepEqual(poll2.toPublish, []);

  // Cross-poll unattested case: B was seen at `now` (unattested yet), A arrives at `later` with ts=1 -> B still wins
  const unattestedCrossPoll = planHandleAttestations({
    entries: [
      entry(B, "honest", now - 5_000, { type: "handle_claim", handle: "alice" }, "sig_honest"),
      entry(A, "hijack_late", 1, { type: "handle_claim", handle: "alice" }, "sig_hijack_late"),
    ],
    attesterPk: ORACLE,
    state: plan.nextState,
    now: later,
  });
  assert.deepEqual(unattestedCrossPoll.toPublish, [
    {
      type: "handle_attest",
      owner: B,
      handle: "alice",
      claim_ts: now - 5_000,
      claim_sig: "sig_honest",
      observed_at: now,
    },
  ]);
});

test("handles: planHandleAttestations emits idempotent clearing slots on release and prunes firstSeen", () => {
  const now = 1_700_000_100_000;
  const entries: LogEntry[] = [
    // A was previously attested on @alice, then released
    entry(A, "a1", now - 10_000, { type: "handle_claim", handle: "alice" }, "sig_a1"),
    entry(ORACLE, "att_a", now - 9_000, {
      type: "handle_attest",
      owner: A,
      handle: "alice",
      claim_ts: now - 10_000,
      claim_sig: "sig_a1",
      observed_at: now - 9_000,
    }),
    entry(A, "a_rel", now - 1_000, { type: "handle_release" }, "sig_a_rel"),
    // B holds @bob and is already attested for sig_b_new
    entry(B, "b_new", now - 5_000, { type: "handle_claim", handle: "bob" }, "sig_b_new"),
    entry(ORACLE, "att_b", now - 4_000, {
      type: "handle_attest",
      owner: B,
      handle: "bob",
      claim_ts: now - 5_000,
      claim_sig: "sig_b_new",
      observed_at: now - 4_000,
    }),
  ];

  const poll1 = planHandleAttestations({
    entries,
    attesterPk: ORACLE,
    state: {
      bootstrapped: true,
      firstSeen: {
        [`${A}:sig_a1`]: now - 9_500,
        [`${B}:sig_b_old`]: now - 50_000,
        [`${B}:sig_b_new`]: now - 4_500,
        [`${C}:sig_evicted`]: now - 90_000,
      },
    },
    now,
  });

  assert.deepEqual(poll1.toPublish, [
    {
      type: "handle_attest",
      owner: A,
      handle: "",
      claim_ts: 0,
      claim_sig: "",
      observed_at: now,
    },
  ]);
  // Only currently live claims remain in firstSeen
  assert.deepEqual(poll1.nextState, {
    bootstrapped: true,
    firstSeen: {
      [`${B}:sig_b_new`]: now - 4_500,
    },
  });

  // Next poll with the clearing slot published: idempotent, nothing more emitted
  const poll2 = planHandleAttestations({
    entries: [
      ...entries,
      entry(ORACLE, "att_a_clear", now + 100, poll1.toPublish[0], "sig_clear"),
    ],
    attesterPk: ORACLE,
    state: poll1.nextState,
    now: now + 5_000,
  });
  assert.deepEqual(poll2.toPublish, []);
});

test("handles: stateSlotFor and compactLog keep one handle_attest slot per (issuer, owner)", () => {
  const slotA = stateSlotFor({ type: "handle_attest", owner: A });
  const slotAUpper = stateSlotFor({ type: "handle_attest", owner: A.toUpperCase() });
  assert.equal(slotA, stateSlot("handle_attest", A));
  assert.equal(slotAUpper, slotA);
  assert.notEqual(slotA, stateSlotFor({ type: "handle_attest", owner: B }));

  const oldAtt = entry(ORACLE, "s1", 100, { type: "handle_attest", owner: A, handle: "alice", claim_ts: 90, claim_sig: "s1", observed_at: 100 }, "sig1");
  const newAtt = entry(ORACLE, "s2", 200, { type: "handle_attest", owner: A, handle: "", claim_ts: 0, claim_sig: "", observed_at: 200 }, "sig2");
  const otherOwner = entry(ORACLE, "s3", 150, { type: "handle_attest", owner: B, handle: "bob", claim_ts: 140, claim_sig: "sb", observed_at: 150 }, "sig3");
  const compacted = compactLog("handles", {
    [`${ORACLE}:s1`]: oldAtt,
    [`${ORACLE}:s2`]: newAtt,
    [`${ORACLE}:s3`]: otherOwner,
  });
  assert.equal(`${ORACLE}:s1` in compacted, false);
  assert.equal(`${ORACLE}:s2` in compacted, true);
  assert.equal(`${ORACLE}:s3` in compacted, true);
});

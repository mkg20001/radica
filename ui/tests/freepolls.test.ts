import test from "node:test";
import assert from "node:assert/strict";
import { blake3 } from "@noble/hashes/blake3.js";
import { ContractContainer, ContractKey, ContractType, GetResponse, WasmContractV1 } from "@freenetorg/freenet-stdlib";
import { ContractCodeT } from "@freenetorg/freenet-stdlib/common";
import { contractKeyFromGetResponse } from "../src/contractKey.ts";
import { fillFreepolls, freepollsCard, freepollsLink, parsePoll, pollHref, pollSchema, submitPollVote, votable, type PollNet, type Voter } from "../src/freepolls.ts";

const POLL = "FhT3HnNwsKk7aa5MaGh9dtLFMcAHD8KdwYV2Sw7RVezY";
const OTHER_POLL = new ContractKey(new Uint8Array(32).fill(7)).encode();
const PARAMS_HEX = "ab".repeat(60);
const link = `vote! http://127.0.0.1:7509/v1/contract/web/X/#/f/${POLL}.${PARAMS_HEX} #poll`;
const state = (schema: object, answers: object[]) =>
  new TextEncoder().encode(JSON.stringify({
    schema_json: JSON.stringify(schema),
    schema_sig: "x",
    responses: Object.fromEntries(answers.map((a, i) => [String(i), { ts: 1, answers_json: JSON.stringify(a), sig: "x" }])),
  }));
const pollStateWithResponses = (responses: Record<string, { ts?: number; answers_json: string; sig?: string; ante?: string }>) =>
  new TextEncoder().encode(JSON.stringify({
    schema_json: JSON.stringify(pollSchema({ question: "Pick?", options: ["A", "B"], multi: false })),
    schema_sig: "sig",
    responses: Object.fromEntries(
      Object.entries(responses).map(([k, r]) => [k, { ts: r.ts ?? 1, answers_json: r.answers_json, sig: r.sig ?? "s", ...(r.ante ? { ante: r.ante } : {}) }]),
    ),
  }));
const fakeVoter = (pk = "aa".repeat(32)): Voter => ({
  pk,
  sign: async (msg) => `sig:${msg}`,
});
const decodeDelta = (delta: Uint8Array) => JSON.parse(new TextDecoder().decode(delta));

test("freepolls: the poll of a link in a caption", () => {
  assert.deepEqual(freepollsLink(link), { id: POLL, params: "ab".repeat(60) });
  assert.equal(freepollsLink("#/f/short.abc"), null);
  assert.match(freepollsCard(link), new RegExp(`data-poll="${POLL}" data-params="${"ab".repeat(60)}"`));
  // the link Radica writes for a poll it creates is one it reads back
  assert.deepEqual(freepollsLink(`Q?\n\n${pollHref("http://127.0.0.1:7509", POLL, "cd".repeat(70))}`), { id: POLL, params: "cd".repeat(70) });
  assert.equal(freepollsCard("plain"), "");
});

test("freepolls: a poll state is tallied", () => {
  const qs = [
    { id: "a", kind: "single", text: "Pick", options: ["x", "y"], required: true },
    { id: "b", kind: "multi", text: "Any", options: ["p", "q"], required: false },
    { id: "c", kind: "avail", text: "When", options: ["mon", "tue"], required: false },
    { id: "d", kind: "text", text: "Why", options: [], required: false },
  ];
  const p = parsePoll(state({ title: "T", questions: qs, allowed: [] }, [
    { a: 1, b: [0, 1, 1], c: [1, 2], d: "hi" },
    { a: 1, b: [1], c: [1, 1] },
    { a: 9, b: "bad" }, // out of range or malformed: counted as answered, tallies nothing
  ]))!;
  assert.equal(p.responses, 3);
  assert.equal(p.invite, true);
  assert.deepEqual(p.questions.map((q) => q.counts), [[0, 2], [1, 2], [2, 1], []]);
  assert.equal(p.questions[3].answered, 1);
  assert.equal(parsePoll(new TextEncoder().encode("nope")), null);
});

test("freepolls: what can be voted on in Radica, and the schema it publishes", () => {
  const schema = pollSchema({ question: "Lunch?", options: ["pizza", "sushi"], multi: true });
  assert.deepEqual(schema.questions[0], { id: "q1", kind: "multi", text: "Lunch?", options: ["pizza", "sushi"], required: true });
  const open = parsePoll(state(schema, [{ q1: [0] }]))!;
  assert.equal(votable(open), true);
  assert.deepEqual(open.byKey["0"].answers, { q1: [0] });
  assert.equal(votable(parsePoll(state({ ...schema, allowed: [] }, []))!), false); // invite only: the invite secret votes
  assert.equal(votable(parsePoll(state({ title: "D", questions: [{ id: "a", kind: "avail", options: ["mon"] }] }, []))!), false);
});


test("contractKeyFromGetResponse: extracts codePart from r.key, contract.key.code, codeHash, blake3(wasm), and handles fallbacks", () => {
  const inst = ContractKey.fromInstanceId(POLL).bytes();
  const fallback = ContractKey.fromInstanceId(OTHER_POLL);
  const codeA = new Uint8Array(32).fill(11);
  const codeB = new Uint8Array(32).fill(22);
  const codeC = new Uint8Array(32).fill(33);
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const emptyContainer = new ContractContainer(ContractType.WasmContractV1, new WasmContractV1(null, [], null));

  // 1. r.key.codePart() (32 bytes) on ContractKey instance is returned directly
  const keyWithCode = new ContractKey(inst, codeA);
  const out1 = contractKeyFromGetResponse(new GetResponse(keyWithCode, emptyContainer, []), fallback);
  assert.equal(out1, keyWithCode);
  assert.deepEqual(out1.codePart(), codeA);

  // 2. r.contract.contract.key.code (32 bytes) when r.key has no codePart
  const keyNoCode = new ContractKey(inst);
  const containerWithKeyCode = new ContractContainer(
    ContractType.WasmContractV1,
    new WasmContractV1(null, [], new ContractKey(inst, codeB)),
  );
  const out2 = contractKeyFromGetResponse(new GetResponse(keyNoCode, containerWithKeyCode, []), fallback);
  assert.equal(out2.encode(), POLL);
  assert.deepEqual(out2.codePart(), codeB);

  // 3. r.contract.contract.data.codeHash (32 bytes) when contract.key.code is absent
  const containerWithHash = new ContractContainer(
    ContractType.WasmContractV1,
    new WasmContractV1(new ContractCodeT([], Array.from(codeC)), [], null),
  );
  const out3 = contractKeyFromGetResponse(new GetResponse(keyNoCode, containerWithHash, []), fallback);
  assert.equal(out3.encode(), POLL);
  assert.deepEqual(out3.codePart(), codeC);

  // 4. blake3(r.contract.contract.data.data) when codeHash is absent/empty
  const containerWithWasm = new ContractContainer(
    ContractType.WasmContractV1,
    new WasmContractV1(new ContractCodeT(Array.from(wasm), []), [], null),
  );
  const out4 = contractKeyFromGetResponse(new GetResponse(keyNoCode, containerWithWasm, []), fallback);
  assert.equal(out4.encode(), POLL);
  assert.deepEqual(out4.codePart(), blake3(wasm));

  // 5. Fallback when no codePart is present anywhere
  const out5 = contractKeyFromGetResponse(new GetResponse(keyNoCode, emptyContainer, []), fallback);
  assert.equal(out5, keyNoCode);
  assert.equal(out5.encode(), POLL);
  assert.equal(out5.codePart()?.length ?? 0, 0);

  // 6. Fallback when r.key has invalid/missing instance bytes
  const brokenResp = { key: { bytes: () => new Uint8Array(3), codePart: () => null }, contract: undefined, state: [] } as unknown as GetResponse;
  const out6 = contractKeyFromGetResponse(brokenResp, fallback);
  assert.equal(out6, fallback);
});

test("submitPollVote: fetches id with fetchCode = true (getWithKey and get fallback) while passive fillFreepolls/refreshLive stay fetchCode = false", async () => {
  const localKey = new ContractKey(ContractKey.fromInstanceId(POLL).bytes(), new Uint8Array(32).fill(1));
  const rawState = pollStateWithResponses({});
  const poll = parsePoll(rawState)!;

  // 1. Uses getWithKey(id, true) when provided
  const getWithKeyCalls: { instance: string; fetchCode: boolean | undefined }[] = [];
  const getCalls: { instance: string; fetchCode: boolean | undefined }[] = [];
  const netWithKey: PollNet = {
    get: async (instance, fetchCode) => {
      getCalls.push({ instance, fetchCode });
      return rawState;
    },
    getWithKey: async (instance, fetchCode) => {
      getWithKeyCalls.push({ instance, fetchCode });
      return { state: rawState, key: localKey };
    },
    put: async () => {},
    update: async () => {},
  };
  await submitPollVote(POLL, PARAMS_HEX, poll, { q1: 0 }, netWithKey, () => {}, {
    voter: async () => fakeVoter(),
    localPollKey: async () => localKey,
    proof: async () => "deadbeef",
  });
  assert.deepEqual(getWithKeyCalls, [{ instance: POLL, fetchCode: true }]);
  assert.deepEqual(getCalls, []);

  // 2. Falls back to get(id, true) when getWithKey is omitted
  const fallbackGetCalls: { instance: string; fetchCode: boolean | undefined }[] = [];
  const netFallback: PollNet = {
    get: async (instance, fetchCode) => {
      fallbackGetCalls.push({ instance, fetchCode });
      return rawState;
    },
    put: async () => {},
    update: async () => {},
  };
  await submitPollVote(POLL, PARAMS_HEX, poll, { q1: 1 }, netFallback, () => {}, {
    voter: async () => fakeVoter(),
    localPollKey: async () => localKey,
    proof: async () => "deadbeef",
  });
  assert.deepEqual(fallbackGetCalls, [{ instance: POLL, fetchCode: true }]);

  // 3. Passive fillFreepolls and refreshLive keep fetchCode = false (omitted / falsy)
  const passiveCalls: { instance: string; fetchCode: boolean | undefined }[] = [];
  const passiveId = new ContractKey(new Uint8Array(32).fill(42)).encode();
  const availState = state({ title: "Passive", questions: [{ id: "a", kind: "avail", text: "Day", options: ["Mon"], required: false }] }, [{ a: [1] }]);
  const passiveNet: PollNet = {
    get: async (instance, fetchCode) => {
      passiveCalls.push({ instance, fetchCode });
      return availState;
    },
    put: async () => {},
    update: async () => {},
  };

  let intervalCb: (() => void) | undefined;
  const origSetInterval = globalThis.setInterval;
  const origDocument = (globalThis as { document?: unknown }).document;

  const headSmall = { textContent: "1 response · vote with the link above" };
  const barEl = { style: { width: "100%" } };
  const countB = { textContent: "1" };
  const liEl = {
    querySelector: (sel: string) => (sel === "b" ? countB : sel === ".fp-bar" ? barEl : null),
  };
  const qEl = {
    querySelectorAll: (sel: string) => (sel === "li" ? [liEl] : []),
  };
  const card: Record<string, unknown> = {
    dataset: { poll: passiveId } as Record<string, string>,
    isConnected: true,
    innerHTML: "",
    querySelector: (sel: string) => (sel === ".fp-head small" ? headSmall : null),
    querySelectorAll: (sel: string) => (sel === ".fp-q" ? [qEl] : []),
  };
  const root = {
    querySelectorAll: (sel: string) => (sel === ".fp-card:not([data-state])" ? [card] : []),
  } as unknown as ParentNode;

  globalThis.setInterval = ((fn: () => void) => {
    intervalCb = fn;
    return { unref() {} } as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval;
  (globalThis as { document?: unknown }).document = {
    hidden: false,
    querySelectorAll: (sel: string) => (sel === '.fp-card[data-state="ready"]' ? [card] : []),
  };

  try {
    fillFreepolls(root, passiveNet);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal((card.dataset as Record<string, string>).state, "ready");
    assert.deepEqual(passiveCalls, [{ instance: passiveId, fetchCode: undefined }]);
    assert.ok(intervalCb, "fillFreepolls should schedule refreshLive");
    intervalCb!();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(passiveCalls, [
      { instance: passiveId, fetchCode: undefined },
      { instance: passiveId, fetchCode: undefined },
    ]);
  } finally {
    globalThis.setInterval = origSetInterval;
    if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDocument;
  }
});

test("submitPollVote: targets id's ContractKey (and fetched.key codePart) when localPollKey mismatches id", async () => {
  const mismatchedLocalKey = new ContractKey(ContractKey.fromInstanceId(OTHER_POLL).bytes(), new Uint8Array(32).fill(9));
  const fetchedCode = new Uint8Array(32).fill(55);
  const fetchedKey = new ContractKey(ContractKey.fromInstanceId(POLL).bytes(), fetchedCode);
  const rawState = pollStateWithResponses({});
  const poll = parsePoll(rawState)!;

  const updatedKeys: ContractKey[] = [];
  const net: PollNet = {
    get: async () => rawState,
    getWithKey: async () => ({ state: rawState, key: fetchedKey }),
    put: async () => {},
    update: async (key) => { updatedKeys.push(key); },
  };
  await submitPollVote(POLL, PARAMS_HEX, poll, { q1: 0 }, net, () => {}, {
    voter: async () => fakeVoter(),
    localPollKey: async () => mismatchedLocalKey,
    proof: async () => "ante",
  });
  assert.equal(updatedKeys.length, 1);
  assert.equal(updatedKeys[0], fetchedKey);
  assert.equal(updatedKeys[0].encode(), POLL);
  assert.deepEqual(updatedKeys[0].codePart(), fetchedCode);

  // Even when fetched.key has a mismatched instance id, never update mismatchedLocalKey
  const wrongFetchedKey = new ContractKey(ContractKey.fromInstanceId(OTHER_POLL).bytes(), new Uint8Array(32).fill(77));
  const fallbackKeys: ContractKey[] = [];
  await submitPollVote(
    POLL,
    PARAMS_HEX,
    poll,
    { q1: 0 },
    {
      get: async () => rawState,
      getWithKey: async () => ({ state: rawState, key: wrongFetchedKey }),
      put: async () => {},
      update: async (key) => { fallbackKeys.push(key); },
    },
    () => {},
    {
      voter: async () => fakeVoter(),
      localPollKey: async () => mismatchedLocalKey,
      proof: async () => "ante",
    },
  );
  assert.equal(fallbackKeys.length, 1);
  assert.equal(fallbackKeys[0].encode(), POLL);
  assert.notEqual(fallbackKeys[0].encode(), mismatchedLocalKey.encode());
});

test("submitPollVote: missing poll throws without calling update, and incomplete answers throw before fetching", async () => {
  const rawState = pollStateWithResponses({});
  const poll = parsePoll(rawState)!;
  let gets = 0;
  let updates = 0;
  const netMissing: PollNet = {
    get: async () => { gets++; return null; },
    getWithKey: async () => { gets++; return null; },
    put: async () => {},
    update: async () => { updates++; },
  };

  await assert.rejects(
    submitPollVote(POLL, PARAMS_HEX, poll, {}, netMissing, () => {}, { voter: async () => fakeVoter() }),
    /Answer every question first\./,
  );
  assert.equal(gets, 0);

  await assert.rejects(
    submitPollVote(POLL, PARAMS_HEX, poll, { q1: 0 }, netMissing, () => {}, { voter: async () => fakeVoter() }),
    /Poll not found on the network\./,
  );
  assert.equal(gets, 1);
  assert.equal(updates, 0);
});

test("submitPollVote: ante flow (a) Radica build computes ante or reuses existing my ante", async () => {
  const localKey = new ContractKey(ContractKey.fromInstanceId(POLL).bytes(), new Uint8Array(32).fill(3));
  const me = fakeVoter("11".repeat(32));

  // 1. Fresh vote on Radica build computes proof once (and uses localKey when fetched.key lacks codePart)
  const freshState = pollStateWithResponses({});
  let proofCalls = 0;
  const sent: { key: ContractKey; body: any }[] = [];
  await submitPollVote(
    POLL,
    PARAMS_HEX,
    parsePoll(freshState)!,
    { q1: 0 },
    {
      get: async () => freshState,
      getWithKey: async () => ({ state: freshState, key: ContractKey.fromInstanceId(POLL) }),
      put: async () => {},
      update: async (key, delta) => { sent.push({ key, body: decodeDelta(delta) }); },
    },
    () => {},
    {
      voter: async () => me,
      localPollKey: async () => localKey,
      proof: async () => { proofCalls++; return "fresh-ante-hex"; },
    },
  );
  assert.equal(proofCalls, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].key, localKey);
  assert.equal(sent[0].body.responses[me.pk].ante, "fresh-ante-hex");

  // 2. Repeat vote on Radica build reuses latestPoll.byKey[me.pk].ante without calling proof
  const existingState = pollStateWithResponses({ [me.pk]: { answers_json: '{"q1":0}', ante: "reused-ante-hex" } });
  let proofCallsRepeat = 0;
  const sentRepeat: any[] = [];
  await submitPollVote(
    POLL,
    PARAMS_HEX,
    parsePoll(freshState)!,
    { q1: 1 },
    {
      get: async () => existingState,
      getWithKey: async () => ({ state: existingState, key: localKey }),
      put: async () => {},
      update: async (_key, delta) => { sentRepeat.push(decodeDelta(delta)); },
    },
    () => {},
    {
      voter: async () => me,
      localPollKey: async () => localKey,
      proof: async () => { proofCallsRepeat++; return "should-not-run"; },
    },
  );
  assert.equal(proofCallsRepeat, 0);
  assert.equal(sentRepeat.length, 1);
  assert.equal(sentRepeat[0].responses[me.pk].ante, "reused-ante-hex");
});

test("submitPollVote: ante flow (b) legacy ante-free other-build poll succeeds without calling proof", async () => {
  const mismatchedLocalKey = new ContractKey(ContractKey.fromInstanceId(OTHER_POLL).bytes(), new Uint8Array(32).fill(4));
  const fetchedKey = new ContractKey(ContractKey.fromInstanceId(POLL).bytes(), new Uint8Array(32).fill(5));
  const legacyState = pollStateWithResponses({ ["22".repeat(32)]: { answers_json: '{"q1":1}' } });
  const me = fakeVoter("33".repeat(32));

  let proofCalls = 0;
  const sent: any[] = [];
  await submitPollVote(
    POLL,
    PARAMS_HEX,
    parsePoll(legacyState)!,
    { q1: 0 },
    {
      get: async () => legacyState,
      getWithKey: async () => ({ state: legacyState, key: fetchedKey }),
      put: async () => {},
      update: async (_key, delta) => { sent.push(decodeDelta(delta)); },
    },
    () => {},
    {
      voter: async () => me,
      localPollKey: async () => mismatchedLocalKey,
      proof: async () => { proofCalls++; return "unexpected"; },
    },
  );
  assert.equal(proofCalls, 0);
  assert.equal(sent.length, 1);
  assert.equal("ante" in sent[0].responses[me.pk], false);
});

test("submitPollVote: ante flow (c) other-build ante poll calls proof immediately when seen, or retries once on /ante/i error with identical ts/answers_json/sig", async () => {
  const mismatchedLocalKey = new ContractKey(ContractKey.fromInstanceId(OTHER_POLL).bytes(), new Uint8Array(32).fill(6));
  const fetchedKey = new ContractKey(ContractKey.fromInstanceId(POLL).bytes(), new Uint8Array(32).fill(8));
  const me = fakeVoter("44".repeat(32));

  // 1. Existing responses carry ante -> calls proof immediately on first update
  const seenAnteState = pollStateWithResponses({ ["55".repeat(32)]: { answers_json: '{"q1":0}', ante: "other-ante" } });
  let seenProofCalls = 0;
  const seenSent: any[] = [];
  await submitPollVote(
    POLL,
    PARAMS_HEX,
    parsePoll(seenAnteState)!,
    { q1: 1 },
    {
      get: async () => seenAnteState,
      getWithKey: async () => ({ state: seenAnteState, key: fetchedKey }),
      put: async () => {},
      update: async (_key, delta) => { seenSent.push(decodeDelta(delta)); },
    },
    () => {},
    {
      voter: async () => me,
      localPollKey: async () => mismatchedLocalKey,
      proof: async () => { seenProofCalls++; return "immediate-ante"; },
    },
  );
  assert.equal(seenProofCalls, 1);
  assert.equal(seenSent.length, 1);
  assert.equal(seenSent[0].responses[me.pk].ante, "immediate-ante");

  // 2. 0-response / no-seen-ante poll rejects with /ante/i -> computes proof once and retries with same ts, answers_json, sig
  const emptyState = pollStateWithResponses({});
  let retryProofCalls = 0;
  const attempts: any[] = [];
  await submitPollVote(
    POLL,
    PARAMS_HEX,
    parsePoll(emptyState)!,
    { q1: 0 },
    {
      get: async () => emptyState,
      getWithKey: async () => ({ state: emptyState, key: fetchedKey }),
      put: async () => {},
      update: async (_key, delta) => {
        const parsed = decodeDelta(delta);
        attempts.push(parsed);
        if (attempts.length === 1) throw new Error("contract rejected: missing Ante proof");
      },
    },
    () => {},
    {
      voter: async () => me,
      localPollKey: async () => mismatchedLocalKey,
      proof: async () => { retryProofCalls++; return "retried-ante"; },
    },
  );
  assert.equal(retryProofCalls, 1);
  assert.equal(attempts.length, 2);
  const first = attempts[0].responses[me.pk];
  const second = attempts[1].responses[me.pk];
  assert.equal("ante" in first, false);
  assert.equal(second.ante, "retried-ante");
  assert.equal(second.ts, first.ts);
  assert.equal(second.answers_json, first.answers_json);
  assert.equal(second.sig, first.sig);

  // 3. Non-ante error is rethrown without computing proof or retrying
  let nonAnteProofCalls = 0;
  let nonAnteAttempts = 0;
  await assert.rejects(
    submitPollVote(
      POLL,
      PARAMS_HEX,
      parsePoll(emptyState)!,
      { q1: 0 },
      {
        get: async () => emptyState,
        getWithKey: async () => ({ state: emptyState, key: fetchedKey }),
        put: async () => {},
        update: async () => {
          nonAnteAttempts++;
          throw new Error("Freenet request timeout");
        },
      },
      () => {},
      {
        voter: async () => me,
        localPollKey: async () => mismatchedLocalKey,
        proof: async () => { nonAnteProofCalls++; return "should-not-run"; },
      },
    ),
    /Freenet request timeout/,
  );
  assert.equal(nonAnteProofCalls, 0);
  assert.equal(nonAnteAttempts, 1);
});

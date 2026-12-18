// Run with: npm test
// TASK-093 test-9: live updates ("Reality check: live DMs", cause 1). On the current node a GET with `subscribe: true`
// registers no notification channel; only an explicit SubscribeRequest does (and the node never answers it: the
// stdlib's 30 s "Request timeout"). Radica used to rely on the GET flag and counted the contract as live anyway, so new
// DMs, call rings and feed changes reached a running app only after minutes or a restart.
// Here the real freenet-stdlib 0.4.0 `FreenetWsApi` runs `network.ts`' real `connect()` over a fake WebSocket; the node
// behind it (flatbuffers decoded and encoded with the stdlib's own tables) behaves like freenet 0.2.177 in that check:
// a GET answers state or `client error: missing contract: <key>`, a GET's subscribe flag registers nothing, an explicit
// Subscribe registers the socket and is never answered, a write notifies only the explicitly subscribed sockets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomBytes } from "node:crypto";
import * as flatbuffers from "flatbuffers"; // freenet-stdlib's own encoder (its dependency, hoisted by npm)
import { ClientRequest, ClientRequestType, ContractRequestType } from "@freenetorg/freenet-stdlib/client-request";
import { ContractResponseT, ContractResponseType, ErrorT, GetResponseT, HostResponse, HostResponseT, HostResponseType, UpdateNotificationT } from "@freenetorg/freenet-stdlib/host-response";
import { DeltaUpdateT, UpdateDataT, UpdateDataType } from "@freenetorg/freenet-stdlib/common";

// Node has no Vite: resolve the `?url` wasm imports to their own specifier (as legacyCarry.test.ts)
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.endsWith("?url")) return { url: "data:text/javascript," + encodeURIComponent("export default " + JSON.stringify(s)), shortCircuit: true };
  return next(s, c);
}`));
globalThis.fetch = (async (url: string) => new Response(new TextEncoder().encode(String(url)))) as typeof fetch;

const { FreenetWsApi, ContractKey } = await import("@freenetorg/freenet-stdlib");

// The stdlib's REQUEST_TIMEOUT_MS (30 s) is shortened for the Subscribe requests only, so its timeout happens during a
// test; GETs keep theirs. Long timers (network.ts' 45 s timeout, watchdog, backoff) never keep the test process open.
const SUB_TIMEOUT_MS = 400;
const st = globalThis.setTimeout;
const si = globalThis.setInterval;
let subscribeTimer = false;
const proto = FreenetWsApi.prototype as unknown as { awaitResponse(q: unknown[], k: string): Promise<unknown>; pendingSubscribes?: unknown };
const awaitResponse = proto.awaitResponse;
proto.awaitResponse = function (this: { pendingSubscribes: unknown[] }, queue: unknown[], key: string) {
  subscribeTimer = queue === this.pendingSubscribes;
  try {
    return awaitResponse.call(this, queue, key);
  } finally {
    subscribeTimer = false;
  }
};
globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => {
  if (subscribeTimer && ms === 30_000) ms = SUB_TIMEOUT_MS;
  const t = st(f, ms, ...a);
  if ((ms ?? 0) >= 2000) t.unref();
  return t;
}) as typeof setTimeout;
globalThis.setInterval = ((f: () => void, ms?: number) => si(f, ms).unref()) as typeof setInterval;

// the node's expected Error replies and the swallowed Subscribe timeout are logged by network.ts: keep the output readable
for (const level of ["warn", "debug"] as const) {
  const orig = console[level].bind(console);
  console[level] = (...a: unknown[]) => void (String(a[0]).startsWith("[Freenet]") || orig(...a));
}

const unhandled: unknown[] = [];
process.on("unhandledRejection", (e) => unhandled.push(e));

const { FreenetNetwork, contractKey } = await import("../src/network.ts");

// ---- the fake node ----
type KeyT = { instance: { data: number[] } | null; code: number[] };
type Wire = { op: "get" | "answer" | "error" | "subscribe" | "notify"; inst: string; ws: FakeWs; subscribe?: boolean; fetch?: boolean };
const instOf = (k: KeyT) => new ContractKey(Uint8Array.from(k.instance?.data ?? []), k.code?.length ? Uint8Array.from(k.code) : undefined).encode();
const bytesOf = (r: HostResponseT) => {
  const b = new flatbuffers.Builder(1024);
  HostResponse.finishHostResponseBuffer(b, r.pack(b));
  return b.asUint8Array().slice().buffer;
};

class FakeNode {
  states = new Map<string, Uint8Array>(); // what the node holds; anything else is a missing contract
  subscribers = new Map<string, Set<FakeWs>>(); // explicit Subscribe only (Reproduction 2)
  keys = new Map<string, KeyT>();
  wire: Wire[] = [];
  sockets: FakeWs[] = [];
  pendingGets = new Map<FakeWs, Map<string, number>>();
  overlaps: string[] = []; // a Subscribe that arrived while a GET of its key was unanswered on that socket
  /** ms until the node answers a GET; `failOnce`: instance ids whose next GET gets an Error naming them (not "missing"). */
  delay: (inst: string, fetch: boolean) => number = () => 15;
  failOnce = new Set<string>();
  failSubscribeOnce = new Set<string>();

  receive(ws: FakeWs, bytes: Uint8Array) {
    const req = ClientRequest.getRootAsClientRequest(new flatbuffers.ByteBuffer(bytes)).unpack();
    if (req.clientRequestType !== ClientRequestType.ContractRequest) return;
    const cr = req.clientRequest as { contractRequestType: number; contractRequest: { key: KeyT; fetchContract?: boolean; subscribe?: boolean } };
    const key = cr.contractRequest.key;
    const inst = instOf(key);
    this.keys.set(inst, key);
    let pend = this.pendingGets.get(ws);
    if (!pend) this.pendingGets.set(ws, (pend = new Map()));
    const pending = pend;
    if (cr.contractRequestType === ContractRequestType.Get) {
      const fetch = !!cr.contractRequest.fetchContract;
      this.wire.push({ op: "get", inst, ws, subscribe: !!cr.contractRequest.subscribe, fetch });
      pending.set(inst, (pending.get(inst) ?? 0) + 1);
      st(() => {
        pending.set(inst, pending.get(inst)! - 1);
        if (ws.closed) return;
        const state = this.states.get(inst);
        if (this.failOnce.delete(inst)) {
          this.wire.push({ op: "error", inst, ws });
          ws.deliver(new HostResponseT(HostResponseType.Error, new ErrorT(`client error: request failed for ${inst}: try again`)));
        } else if (!state) {
          this.wire.push({ op: "error", inst, ws });
          ws.deliver(new HostResponseT(HostResponseType.Error, new ErrorT(`client error: missing contract: ${inst}`)));
        } else {
          this.wire.push({ op: "answer", inst, ws });
          ws.deliver(new HostResponseT(HostResponseType.ContractResponse, new ContractResponseT(ContractResponseType.GetResponse, new GetResponseT(key as never, null, [...state]))));
        }
      }, this.delay(inst, fetch));
    } else if (cr.contractRequestType === ContractRequestType.Subscribe) {
      this.wire.push({ op: "subscribe", inst, ws });
      if ((pending.get(inst) ?? 0) > 0) this.overlaps.push(inst);
      if (this.failSubscribeOnce.delete(inst)) {
        st(() => {
          if (ws.closed) return;
          this.wire.push({ op: "error", inst, ws });
          ws.deliver(new HostResponseT(HostResponseType.Error, new ErrorT(`client error: subscribe failed for ${inst}`)));
        }, 10);
        return;
      }
      if (!this.subscribers.has(inst)) this.subscribers.set(inst, new Set());
      this.subscribers.get(inst)!.add(ws); // and no answer, like the node today
    }
  }

  /** Someone else appends `delta` to contract `inst`: every explicitly subscribed open socket hears it. */
  write(inst: string, delta: string) {
    const key = this.keys.get(inst)!;
    for (const ws of this.subscribers.get(inst) ?? []) {
      if (ws.closed) continue;
      this.wire.push({ op: "notify", inst, ws });
      const update = new UpdateDataT(UpdateDataType.DeltaUpdate, new DeltaUpdateT([...new TextEncoder().encode(delta)]));
      ws.deliver(new HostResponseT(HostResponseType.ContractResponse, new ContractResponseT(ContractResponseType.UpdateNotification, new UpdateNotificationT(key as never, update))));
    }
  }

  count(op: Wire["op"], inst: string, ws?: FakeWs) {
    return this.wire.filter((w) => w.op === op && w.inst === inst && (!ws || w.ws === ws)).length;
  }
}

let node: FakeNode;

/** The browser WebSocket surface the stdlib and network.ts use; never touches the network. */
class FakeWs {
  binaryType = "blob";
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  closed = false;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();
  node = node;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    this.node.sockets.push(this);
    st(() => this.emit("open", {}), 1);
  }
  addEventListener(type: string, f: (ev: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(f);
  }
  removeEventListener(type: string, f: (ev: unknown) => void) {
    this.listeners.get(type)?.delete(f);
  }
  private emit(type: string, ev: unknown) {
    for (const f of this.listeners.get(type) ?? []) f(ev);
  }
  send(bytes: Uint8Array) {
    if (this.closed) throw new Error("socket closed");
    this.node.receive(this, bytes);
  }
  deliver(r: HostResponseT) {
    this.onmessage?.({ data: bytesOf(r) });
  }
  /** Closed by the client (network.ts' `drop`) or by the node going away (`serverClose`). */
  close() {
    if (this.closed) return;
    this.closed = true;
    st(() => this.emit("close", { code: 1006, reason: "gone" }), 1);
  }
  serverClose() {
    this.close();
  }
}
(globalThis as { WebSocket?: unknown }).WebSocket = FakeWs;

// ---- helpers ----
const enc = new TextEncoder();
const sleep = (ms: number) => new Promise((r) => st(r, ms));
const within = <T>(p: Promise<T>, ms = 3000) => {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, rej) => (t = st(() => rej(new Error("never settled")), ms)))]).finally(() => clearTimeout(t));
};
const hex = () => randomBytes(32).toString("hex");
const logState = () => enc.encode(JSON.stringify({ entries: {} }));
/** A network on a new fake node with the contracts `ids` published. */
async function setup(...ids: string[]) {
  node = new FakeNode();
  const changes: [string, unknown][] = [];
  const net = new FreenetNetwork((id, change) => changes.push([id, change]));
  const insts: string[] = [];
  for (const id of ids) {
    const inst = (await contractKey(id as never)).encode();
    node.states.set(inst, logState());
    insts.push(inst);
  }
  return { net, changes, insts };
}
/** Samples `liveAge(id)` every millisecond until stopped: true if it was ever set while no Subscribe for `inst` had
 *  reached the node on the current socket. */
function liveWithoutSubscribe(net: InstanceType<typeof FreenetNetwork>, id: string, inst: string) {
  let bad = false;
  let on = true;
  (async () => {
    while (on) {
      const ws = node.sockets.at(-1);
      if (net.liveAge(id as never) !== null && (!ws || node.count("subscribe", inst, ws) === 0)) bad = true;
      await sleep(1);
    }
  })();
  return () => ((on = false), bad);
}

test("getText of an existing contract: one explicit Subscribe, after its GET was answered; live only from then on", async () => {
  const id = `log:inbox/${hex()}`;
  const { net, insts: [inst] } = await setup(id);
  assert.equal(net.liveAge(id as never), null, "nothing live before the first read");
  const stop = liveWithoutSubscribe(net, id, inst);
  const text = await within(net.getText(id as never, true));
  assert.ok(text, "the reader gets the state");
  await sleep(20);
  assert.equal(stop(), false, "liveAge stays null until the Subscribe went out on this socket");
  assert.equal(node.count("subscribe", inst), 1, "exactly one SubscribeRequest");
  const ops = node.wire.filter((w) => w.inst === inst).map((w) => w.op);
  assert.deepEqual(ops, ["get", "answer", "subscribe"], "the Subscribe goes out only after the GET settled");
  assert.equal(node.wire.find((w) => w.inst === inst && w.op === "get")!.subscribe, true, "the GET keeps subscribe: true");
  assert.notEqual(net.liveAge(id as never), null);
  assert.deepEqual(net.liveIds(), [id]);

  // a second read on the same socket: a GET again, no second Subscribe
  assert.ok(await within(net.getText(id as never, true)));
  await sleep(20);
  assert.equal(node.count("get", inst), 2);
  assert.equal(node.count("subscribe", inst), 1, "once per contract per socket");
  assert.deepEqual(node.overlaps, []);
});

test("an UpdateNotification for the subscribed contract reaches onChange with the delta", async () => {
  const id = `log:dm/${hex()}`;
  const other = `log:dm/${hex()}`;
  const { net, changes, insts: [inst, otherInst] } = await setup(id, other);
  await within(net.getText(id as never, true));
  await sleep(20);
  node.write(inst, `{"entries":{"k":"v"}}`); // Alice appends from her own socket
  await sleep(20);
  assert.equal(node.count("notify", inst), 1, "the node pushed the change to this socket");
  assert.deepEqual(changes, [[id, { delta: `{"entries":{"k":"v"}}` }]]);
  node.write(otherInst, "{}"); // a contract this app never read: no channel, no onChange
  await sleep(20);
  assert.equal(changes.length, 1);
});

test("a missing contract: no Subscribe, not live", async () => {
  const id = `log:nothing/${hex()}`;
  const { net } = await setup();
  const inst = (await contractKey(id as never)).encode();
  assert.equal(await within(net.getText(id as never, true)), null);
  await sleep(30);
  assert.equal(node.count("get", inst), 1);
  assert.equal(node.count("subscribe", inst), 0);
  assert.equal(net.liveAge(id as never), null);
});

// TASK-115: the network half of the own-inbox poll. A persona nobody wrote to has no inbox contract at sign-in; the
// first DM creates it later. The next (polled) read finds state and subscribes, so the inbox goes live.
test("a contract missing at the first read and created later: the next read subscribes and goes live", async () => {
  const id = `log:inbox/${hex()}`;
  const { net, changes } = await setup();
  const inst = (await contractKey(id as never)).encode();
  assert.equal(await within(net.getText(id as never, true)), null, "missing: no state");
  await sleep(30);
  assert.equal(node.count("get", inst), 1);
  assert.equal(node.count("subscribe", inst), 0, "a missing contract cannot be subscribed to");
  assert.equal(net.liveAge(id as never), null);
  node.states.set(inst, logState()); // Alice's first DM creates the contract
  const stop = liveWithoutSubscribe(net, id, inst);
  assert.ok(await within(net.getText(id as never, true)), "the second read gets the state");
  await sleep(30);
  assert.equal(stop(), false, "live only once the Subscribe went out");
  assert.equal(node.count("get", inst), 2);
  assert.equal(node.count("subscribe", inst), 1, "exactly one Subscribe");
  assert.notEqual(net.liveAge(id as never), null, "live now: the poll stops");
  node.write(inst, `{"entries":{"m":"x"}}`); // her next message is pushed
  await sleep(20);
  assert.deepEqual(changes.filter(([, c]) => c !== undefined), [[id, { delta: `{"entries":{"m":"x"}}` }]]);
});

test("after the socket drops, a read on the new socket subscribes again", async () => {
  const id = `log:inbox/${hex()}`;
  const { net, changes, insts: [inst] } = await setup(id);
  await within(net.getText(id as never, true));
  await sleep(20);
  const first = node.sockets.at(-1)!;
  assert.equal(node.count("subscribe", inst, first), 1);
  first.serverClose();
  await sleep(20);
  assert.equal(net.liveAge(id as never), null, "the node dropped our subscription with the socket");
  assert.deepEqual(net.liveIds(), []);
  const stop = liveWithoutSubscribe(net, id, inst);
  assert.ok(await within(net.getText(id as never, true)));
  await sleep(20);
  assert.equal(stop(), false);
  const second = node.sockets.at(-1)!;
  assert.notEqual(second, first, "a new socket");
  assert.equal(node.count("subscribe", inst, second), 1, "subscribed again on the new socket");
  assert.notEqual(net.liveAge(id as never), null);
  node.write(inst, `{"x":1}`);
  await sleep(20);
  assert.deepEqual(changes.filter(([, c]) => c !== undefined), [[id, { delta: `{"x":1}` }]], "notifications flow on the new socket");
});

test("the never-answered Subscribe's timeout rejects neither the reader nor another pending GET; it is not re-sent", async () => {
  const id = `log:inbox/${hex()}`;
  const slow = `feed:${hex()}`;
  const { net, insts: [inst, slowInst] } = await setup(id, slow);
  const t0 = Date.now();
  node.delay = (i) => (i === slowInst ? SUB_TIMEOUT_MS + 300 : 15);
  const reader = await within(net.getText(id as never, true));
  assert.ok(reader, "the reader is answered right away");
  assert.ok(Date.now() - t0 < SUB_TIMEOUT_MS, "the reader never waits for the Subscribe");
  await sleep(10);
  assert.equal(node.count("subscribe", inst), 1);
  const pendingOther = net.getText(slow as never, true); // on the wire while the Subscribe times out
  const other = await within(pendingOther, SUB_TIMEOUT_MS + 2000);
  assert.ok(Date.now() - t0 > SUB_TIMEOUT_MS + 15, "the other GET was still pending when the Subscribe timed out");
  assert.ok(other, "the other GET still gets its state");
  assert.notEqual(net.liveAge(id as never), null, "no answer is today's normal: still live");
  await within(net.getText(id as never, true));
  await sleep(20);
  assert.equal(node.count("subscribe", inst), 1, "a timed-out Subscribe is not sent again on the same socket");
  assert.deepEqual(unhandled, [], "no unhandled rejection");
});

test("an Error naming the contract while its Subscribe is pending: the GET is asked once more; the next read subscribes again", async () => {
  const id = `log:dm/${hex()}`;
  const { net, insts: [inst] } = await setup(id);
  await within(net.getText(id as never, true));
  await sleep(10);
  node.failOnce.add(inst); // the stdlib settles the pending Subscribe and the GET of that key with this one Error
  assert.ok(await within(net.getText(id as never, true)), "the GET was re-sent and answered");
  assert.equal(node.count("get", inst), 3);
  await sleep(10);
  await within(net.getText(id as never, true));
  await sleep(20);
  assert.equal(node.count("subscribe", inst), 2, "a Subscribe rejected by an Error (not a timeout) is sent again");
  assert.deepEqual(node.overlaps, [], "never sent while a GET of the key is unanswered");
});

test("a Subscribe never goes out while a GET of the same contract is unanswered on the socket", async () => {
  const id = `log:inbox/${hex()}`;
  const { net, insts: [inst] } = await setup(id);
  const key = await contractKey(id as never);
  node.delay = (_, fetch) => (fetch ? 120 : 15);
  const stop = liveWithoutSubscribe(net, id, inst);
  const p1 = net.getText(id as never, true);
  while (node.count("get", inst) < 1) await sleep(1);
  // a code-fetching GET is not covered by the reader's GET: it waits, then goes out when the first is answered
  const p2 = net.getRawWithKey(key, undefined, true, true);
  await within(Promise.all([p1, p2]));
  await sleep(30);
  assert.equal(stop(), false);
  assert.equal(node.count("get", inst), 2);
  assert.equal(node.count("subscribe", inst), 1);
  assert.deepEqual(node.overlaps, [], "the Subscribe waited for the unanswered GET");
});

test("getRawWithKey: with `watch` it subscribes (Freenet Mail), without it neither the GET nor a Subscribe does", async () => {
  const id = `mail:${hex()}`;
  const plain = `log:other/${hex()}`;
  const { net, changes, insts: [inst, plainInst] } = await setup(id, plain);
  const watched = await within(net.getRawWithKey(await contractKey(id as never), id as never));
  assert.ok(watched);
  const unwatched = await within(net.getRawWithKey(await contractKey(plain as never)));
  assert.ok(unwatched);
  await sleep(20);
  assert.equal(node.count("subscribe", inst), 1);
  assert.equal(node.count("subscribe", plainInst), 0);
  assert.equal(node.wire.find((w) => w.inst === plainInst && w.op === "get")!.subscribe, false);
  assert.notEqual(net.liveAge(id as never), null);
  assert.equal(net.liveAge(plain as never), null);
  node.write(inst, `{"m":1}`);
  await sleep(20);
  assert.deepEqual(changes, [[id, { delta: `{"m":1}` }]]);
});

test("non-timeout Subscribe rejection clears liveAge so the next read subscribes again (TASK-130)", async () => {
  const id = `log:inbox/${hex()}`;
  const { net, insts: [inst] } = await setup(id);
  node.failSubscribeOnce.add(inst);
  await within(net.getText(id as never, true));
  await sleep(30);
  assert.equal(node.count("subscribe", inst), 1);
  assert.equal(net.liveAge(id as never), null, "liveAge cleared after non-timeout Subscribe error");
  await within(net.getText(id as never, true));
  await sleep(20);
  assert.equal(node.count("subscribe", inst), 2, "next read sends a fresh Subscribe");
  assert.notEqual(net.liveAge(id as never), null);
});

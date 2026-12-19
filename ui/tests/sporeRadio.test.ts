import test from "node:test";
import assert from "node:assert/strict";
import { blake3 } from "@noble/hashes/blake3.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import { setMaskBadWords } from "../src/caption.ts";
import {
  sporeRadioLink,
  sporeRadioCard,
  fillSporeRadio,
  parseRadioState,
  radioInstance,
  radioStatus,
  RADIO_CODE_HASH,
  SPORE_REPO,
  LOBBY_CODE_HASH,
  LOBBY_ROOM,
  lobbyInstance,
  parseLobbyStations,
  stationTarget,
  visibleStations,
  hiddenStations,
  hideStation,
  unhideStation,
  decodeSporeInvite,
  setInAppListen,
  getRadioInApp,
  setRadioInApp,
  SPOREFM_URL,
  SPORE_WEB_LISTEN,
} from "../src/sporeRadio.ts";
import { keyOf } from "../src/contractKey.ts";

test("sporeRadio: detects plain URI format spore:radio:<key>", () => {
  const caption = "Tune into my broadcast at spore:radio:5HqW7b9mDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERd !";
  const ref = sporeRadioLink(caption);
  assert.ok(ref);
  assert.equal(ref.djKey, "5HqW7b9mDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERd");
});

test("sporeRadio: detects protocol format spore://radio/<key>", () => {
  const caption = "Listen live: spore://radio/dj_scobru_ambient";
  const ref = sporeRadioLink(caption);
  assert.ok(ref);
  assert.equal(ref.djKey, "dj_scobru_ambient");
});

test("sporeRadio: detects markdown format [Station Name](spore:radio:<key>)", () => {
  const caption = "Check out [📻 Scobru's Chillout Lounge](spore:radio:5HqW7b9mDkH6ZXA6) live now!";
  const ref = sporeRadioLink(caption);
  assert.ok(ref);
  assert.equal(ref.djKey, "5HqW7b9mDkH6ZXA6");
  assert.equal(ref.stationName, "Scobru's Chillout Lounge");
});

test("sporeRadio: returns null when no spore link is in text", () => {
  assert.equal(sporeRadioLink("Just talking about music and vinyl rips"), null);
  assert.equal(sporeRadioLink(""), null);
});

const NOW = 1_700_000_000_000;
const state = (station: object) => new TextEncoder().encode(JSON.stringify({ station, signals: {} }));
const on = (o: object = {}) => ({ station_name: "Late Night Dub", dj_name: "ada", now_playing: "Phylyps", live: true, ts: NOW, ...o });

function base58(bytes: Uint8Array): string {
  const abc = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let out = "";
  for (; n > 0n; n /= 58n) out = abc[Number(n % 58n)] + out;
  for (let i = 0; bytes[i] === 0; i++) out = "1" + out;
  return out;
}

// the parts of a rendered card `fillSporeRadio` touches
function fakeCard(id: string) {
  const badge = {
    status: "unknown",
    className: "spore-radio-offline-badge",
    innerHTML: "STATUS UNKNOWN",
    getAttribute() {
      return this.status;
    },
    setAttribute(_: string, v: string) {
      this.status = v;
    },
  };
  const parts: Record<string, { textContent: string }> = {
    ".spore-radio-station-title": { textContent: "label" },
    ".spore-radio-meta b": { textContent: "" },
    ".spore-radio-np-text": { textContent: "" },
  };
  const card = { getAttribute: () => id, querySelector: (q: string) => (q === "[data-status]" ? badge : parts[q]) };
  const root = { querySelectorAll: () => [card] } as unknown as ParentNode;
  return {
    root,
    badge,
    title: () => parts[".spore-radio-station-title"].textContent,
    dj: () => parts[".spore-radio-meta b"].textContent,
    np: () => parts[".spore-radio-np-text"].textContent,
  };
}

test("sporeRadio: the room's contract is BLAKE3(code hash || room id), case-sensitive", () => {
  const expected = (room: string) => base58(blake3(new Uint8Array([...hexToBytes(RADIO_CODE_HASH), ...new TextEncoder().encode(room)])));
  assert.equal(radioInstance("MyRoom"), expected("MyRoom"));
  assert.equal(radioInstance("myroom"), expected("myroom"));
  assert.notEqual(radioInstance("MyRoom"), radioInstance("myroom"));
  assert.equal(sporeRadioLink("spore:radio:MyRoom")!.djKey, "MyRoom");
});

test("sporeRadio: a state is read with type checks, anything else is unreadable", () => {
  const raw = (s: string) => new TextEncoder().encode(s);
  for (const bytes of [null, raw(""), raw("{oops"), raw("null"), raw("7"), raw('"x"'), raw("[]")]) assert.equal(parseRadioState(bytes), null);
  assert.deepEqual(parseRadioState(raw("{}")), { station_name: "", dj_name: "", now_playing: "", live: false, ts: 0, invite: "" });
  assert.deepEqual(parseRadioState(state({ station_name: 7, dj_name: {}, now_playing: null, live: "true", ts: "now" })), {
    station_name: "", dj_name: "", now_playing: "", live: false, ts: 0, invite: "",
  });
});

test("sporeRadio: online only when live and stamped within 90 s either side", () => {
  const status = (o: object | null) => radioStatus(o && (on(o) as any), NOW);
  assert.equal(status(null), "unknown");
  assert.equal(status({}), "online");
  assert.equal(status({ live: false }), "offline");
  assert.equal(status({ ts: NOW - 89_999 }), "online");
  assert.equal(status({ ts: NOW - 90_000 }), "offline");
  assert.equal(status({ ts: NOW + 89_999 }), "online");
  assert.equal(status({ ts: NOW + 90_000 }), "offline");
  assert.equal(status({ ts: 0 }), "offline");
});

test("sporeRadioCard: unknown until read, never live by default", () => {
  assert.equal(sporeRadioCard("no radio here"), "");
  const card = sporeRadioCard("[\u{1F4FB} Chill FM](spore:radio:unread_room)");
  assert.ok(card.includes('data-status="unknown"') && card.includes("STATUS UNKNOWN"));
  assert.ok(!card.includes("LIVE NOW"));
  for (const s of ["Chill FM", "spore:radio:unread_room", SPORE_REPO, "Spore Radio"]) assert.ok(card.includes(s), s);
});

test("fillSporeRadio: reads a room at most every 30 s and follows it on and off air", async () => {
  const room = "fill_room_online";
  const card = fakeCard(room);
  const asked: string[] = [];
  let station = on();
  let now = NOW;
  const fill = () => fillSporeRadio(card.root, async (i) => (asked.push(i), state(station)), () => now);

  await Promise.all([fill(), fill()]);
  assert.deepEqual(asked, [radioInstance(room)]);
  assert.equal(card.badge.status, "online");
  assert.equal(card.badge.className, "spore-radio-live-badge");
  assert.deepEqual([card.title(), card.dj(), card.np()], ["Late Night Dub", "@ada", "Phylyps"]);

  station = on({ live: false, ts: NOW + 30_000 });
  now = NOW + 29_999;
  await fill();
  assert.equal(asked.length, 1);
  assert.equal(card.badge.status, "online");
  now = NOW + 30_000;
  await fill();
  assert.equal(asked.length, 2);
  assert.equal(card.badge.status, "offline");
  assert.equal(card.badge.className, "spore-radio-offline-badge");

  // a station that stops stamping goes offline without saying so
  station = on({ ts: NOW });
  now = NOW + 120_000;
  await fill();
  assert.equal(card.badge.status, "offline");
});

test("fillSporeRadio: missing, bad or unreadable rooms are unknown, also after being online", async () => {
  const reads: [string, () => Promise<Uint8Array | null>][] = [
    ["missing_room", async () => null],
    ["garbage_room", async () => new TextEncoder().encode("<html>")],
    ["rejecting_room", () => Promise.reject(new Error("timeout"))],
    ["throwing_room", () => { throw new Error("not connected"); }],
  ];
  for (const [room, get] of reads) {
    const card = fakeCard(room);
    await fillSporeRadio(card.root, async () => state(on()), () => NOW);
    assert.equal(card.badge.status, "online", room);
    await fillSporeRadio(card.root, get, () => NOW + 30_000);
    assert.equal(card.badge.status, "unknown", room);
    assert.ok(sporeRadioCard(`spore:radio:${room}`).includes("STATUS UNKNOWN"), room);
  }
});

test("sporeRadio: station text is escaped, and masked as the reader asked", async (t) => {
  t.after(() => setMaskBadWords(true));
  const room = "untrusted_room";
  const evil = '<img src=x onerror=alert(1)>"';
  const get = async () => state(on({ station_name: `fuck ${evil}`, dj_name: `shit ${evil}`, now_playing: `fuck ${evil}`, ts: Date.now() }));
  const card = fakeCard(room);
  await fillSporeRadio(card.root, get);

  for (const [mask, word] of [[true, false], [false, true]] as const) {
    setMaskBadWords(mask);
    const html = sporeRadioCard(`spore:radio:${room}`);
    assert.ok(!html.includes("<img"), "escaped");
    assert.ok(html.includes("&#60;img"));
    assert.equal(/fuck|shit/.test(html), word, `mask ${mask}`);
    assert.ok(html.includes("LIVE NOW"));
    // patched in place as text, never as markup
    await fillSporeRadio(card.root, get);
    for (const text of [card.title(), card.dj(), card.np()]) {
      assert.ok(text.includes(evil));
      assert.equal(/fuck|shit/.test(text), word, `mask ${mask}: ${text}`);
    }
  }

  setMaskBadWords(true);
  assert.ok(!sporeRadioCard("[fuck FM](spore:radio:labelled_room)").includes("fuck FM"), "the link label too");
});

// ---- TASK-116: the lobby, the shared invite, hidden stations, Listen in Radica ----

const PEER = "12D3KooWAbcdefghijkmnopqrstuvwxyzABCDEFGHJKLMN";
const invite = (o: object) => "lp2p:" + Buffer.from(JSON.stringify(o)).toString("base64");
const lobby = (stations: unknown) => new TextEncoder().encode(JSON.stringify({ stations }));
const pub = (o: object = {}) => ({ station_name: "Dub FM", dj_name: "ada", genre: "dub", link: "spore:radio:dub_room", ts: NOW - 1000, ...o });

test("sporeRadio: the lobby contract is keyOf(LOBBY_CODE_HASH, spore-lobby-v1)", () => {
  assert.equal(LOBBY_ROOM, "spore-lobby-v1");
  assert.equal(lobbyInstance(), keyOf(LOBBY_CODE_HASH, new TextEncoder().encode("spore-lobby-v1")).encode());
  const expected = base58(blake3(new Uint8Array([...hexToBytes(LOBBY_CODE_HASH), ...new TextEncoder().encode(LOBBY_ROOM)])));
  assert.equal(lobbyInstance(), expected);
  assert.notEqual(lobbyInstance(), radioInstance(LOBBY_ROOM), "not the radio contract");
});

test("parseLobbyStations: only live spore:radio links, newest first, anything malformed dropped", () => {
  const got = parseLobbyStations(
    lobby({
      a: pub(),
      b: pub({ link: "[My FM](spore:radio:md_room)", ts: NOW }),
      empty: pub({ link: "" }),
      nolink: pub({ link: undefined }),
      js: pub({ link: "javascript:alert(1)" }),
      short: pub({ link: "spore:radio:ab" }),
      stale: pub({ ts: NOW - 120_000 }),
      edge: pub({ ts: NOW - 119_999, link: "spore:radio:edge_room" }),
      future: pub({ ts: NOW + 1 }),
      strts: pub({ ts: String(NOW) }),
      nots: pub({ ts: undefined }),
      notobj: "spore:radio:str_room",
      nul: null,
    }),
    NOW,
  );
  assert.deepEqual(got.map((s) => [s.peer, s.room]), [["b", "md_room"], ["a", "dub_room"], ["edge", "edge_room"]]);
  assert.deepEqual(got.find((s) => s.peer === "a"), { peer: "a", room: "dub_room", station_name: "Dub FM", dj_name: "ada", genre: "dub", ts: NOW - 1000 });
  // untyped strings are emptied, not trusted
  assert.deepEqual(parseLobbyStations(lobby({ a: pub({ station_name: 7, dj_name: {}, genre: null }) }), NOW)[0].station_name, "");
  const raw = (x: string) => new TextEncoder().encode(x);
  for (const bytes of [null, raw(""), raw("{oops"), raw("null"), raw("7"), raw("[]"), raw("{}"), lobby(null), lobby([pub()]), lobby("x")])
    assert.deepEqual(parseLobbyStations(bytes, NOW), []);
});

test("visibleStations: hidden peers, reported and AI-held targets are dropped", () => {
  const list = parseLobbyStations(lobby({ a: pub(), b: pub({ link: "spore:radio:b_room" }), c: pub({ link: "spore:radio:c_room" }), d: pub({ link: "spore:radio:d_room" }) }), NOW);
  assert.equal(stationTarget("b", "b_room"), "spore:b:b_room");
  const seen = visibleStations(list, { hidden: ["a"], reported: new Set([stationTarget("b", "b_room")]), held: new Set([stationTarget("c", "c_room")]) });
  assert.deepEqual(seen.map((s) => s.peer), ["d"]);
  assert.equal(visibleStations(list, {}).length, 4);
  // a target names peer and room: the same room under another peer is not reported
  assert.equal(visibleStations(list, { reported: new Set(["spore:x:b_room"]) }).length, 4);
});

test("parseRadioState: the newest ticketless lp2p invite is shared, ticketed and malformed are ignored", () => {
  const radio = (signals: unknown) => new TextEncoder().encode(JSON.stringify({ station: {}, signals }));
  const old = invite({ peer: PEER, hint: "rtc1.old", stream: "" });
  const fresh = invite({ peer: PEER, hint: "rtc1.new", stream: "rts1.a" });
  const ticketed = invite({ peer: PEER, ticket: "secret" });
  assert.equal(
    parseRadioState(radio({ l1: { offer: old, ts: 1 }, l2: { offer: fresh, ts: 5 }, l3: { offer: ticketed, ts: 9 }, l4: { offer: "lp2p:%%%", ts: 10 }, l5: { offer: "webrtc-sdp", ts: 11 }, l6: 5 }))!.invite,
    fresh,
  );
  assert.equal(parseRadioState(radio({ l1: { offer: ` ${old} `, ts: 1 } }))!.invite, old, "trimmed");
  assert.equal(parseRadioState(radio({ l1: { offer: ticketed, ts: 1 } }))!.invite, "");
  assert.equal(parseRadioState(new TextEncoder().encode('{"station":{}}'))!.invite, "", "no signals");
  assert.equal(parseRadioState(radio("x"))!.invite, "");
  // the contract is unsigned: one bad signal entry must not make the whole room unreadable
  assert.equal(parseRadioState(radio({ bad: null, l1: { offer: old, ts: 1 } }))?.invite, old, "a null signal");
});

test("decodeSporeInvite: a ticketless invite with a base58 peer and printable fields, else null", () => {
  assert.deepEqual(decodeSporeInvite(invite({ peer: PEER, hint: "rtc1.x", stream: "rts1.a" })), { peer: PEER, hint: "rtc1.x", stream: "rts1.a" });
  assert.deepEqual(decodeSporeInvite(invite({ peer: PEER })), { peer: PEER, hint: "", stream: "" });
  for (const bad of [
    invite({ peer: PEER, ticket: "t" }),
    invite({ peer: PEER, ticket: "" }),
    invite({ peer: "0OIl".repeat(10) }),
    invite({ peer: "short" }),
    invite({ peer: 5 }),
    invite({ peer: PEER, hint: "a\nb" }),
    invite({ peer: PEER, stream: 7 }),
    invite({ peer: PEER, stream: "a".repeat(2049) }),
    invite([PEER]),
    "lp2p:" + Buffer.from("{oops").toString("base64"),
    "lp2p:",
    "lp2p:abc def",
    "javascript:alert(1)",
    "",
  ])
    assert.equal(decodeSporeInvite(bad), null, bad);
});

test("hidden stations: add, re-add moves to the end, remove, capped at 500", () => {
  for (const p of hiddenStations()) unhideStation(p);
  assert.deepEqual(hiddenStations(), []);
  hideStation("a");
  hideStation("b");
  hideStation("a");
  assert.deepEqual(hiddenStations(), ["b", "a"]);
  unhideStation("b");
  assert.deepEqual(hiddenStations(), ["a"]);
  for (let i = 0; i < 501; i++) hideStation(`p${i}`);
  const all = hiddenStations();
  assert.equal(all.length, 500);
  assert.ok(!all.includes("a") && !all.includes("p0") && all.at(-1) === "p500", "the oldest go");
  for (const p of all) unhideStation(p);
});

// a card with the two listen buttons `fillSporeRadio` shows or hides
function listenCard(id: string) {
  const btn = () => ({
    hidden: true,
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    removeAttribute(k: string) { delete this.attrs[k]; },
  });
  const web = btn();
  const app = btn();
  const parts: Record<string, unknown> = { ".spore-radio-web-btn": web, ".spore-radio-app-btn": app };
  const card = { getAttribute: () => id, querySelector: (q: string) => parts[q] ?? null };
  return { root: { querySelectorAll: () => [card] } as unknown as ParentNode, web, app };
}

test("fillSporeRadio: Listen buttons need online + an invite; Listen in Radica also needs setInAppListen(true)", async (t) => {
  t.after(() => setInAppListen(false));
  const inv = invite({ peer: PEER, hint: "", stream: "rts1.a" });
  const read = (station: object, signals: object) => async () => new TextEncoder().encode(JSON.stringify({ station, signals }));
  const live = on({ ts: NOW });
  const sig = { l: { offer: inv, ts: 1 } };

  let c = listenCard("listen_off_by_default");
  await fillSporeRadio(c.root, read(live, sig), () => NOW);
  assert.equal(c.web.hidden, false);
  assert.equal(c.web.attrs.href, SPORE_WEB_LISTEN + inv);
  assert.equal(c.app.hidden, true, "in-app is off until main.ts turns it on");

  setInAppListen(true);
  c = listenCard("listen_on");
  await fillSporeRadio(c.root, read(live, sig), () => NOW);
  assert.equal(c.app.hidden, false);
  assert.equal(c.app.attrs["data-invite"], inv);

  for (const [id, station, signals] of [
    ["listen_offline", on({ live: false, ts: NOW }), sig],
    ["listen_stale", on({ ts: NOW - 90_000 }), sig],
    ["listen_noinvite", live, {}],
    ["listen_ticketed", live, { l: { offer: invite({ peer: PEER, ticket: "x" }), ts: 1 } }],
  ] as const) {
    c = listenCard(id);
    await fillSporeRadio(c.root, read(station, signals), () => NOW);
    assert.deepEqual([c.web.hidden, c.app.hidden, c.web.attrs.href, c.app.attrs["data-invite"]], [true, true, undefined, undefined], id);
  }

  // a station going off air hides them again
  c = listenCard("listen_goes_off");
  await fillSporeRadio(c.root, read(live, sig), () => NOW);
  assert.equal(c.app.hidden, false);
  await fillSporeRadio(c.root, read(on({ live: false, ts: NOW }), sig), () => NOW + 30_000);
  assert.deepEqual([c.web.hidden, c.app.hidden, c.app.attrs["data-invite"]], [true, true, undefined]);
  assert.ok(sporeRadioCard("spore:radio:x_room").includes('spore-radio-app-btn" hidden'), "rendered hidden");
});

test("sporeRadio: SPOREFM_URL and SPORE_WEB_LISTEN share the SporeFM origin", () => {
  assert.equal(SPORE_WEB_LISTEN, `${SPOREFM_URL}listen/#`);
  assert.ok(SPOREFM_URL.startsWith("https://"));
});

test("sporeRadio: the Listen in Radica switch (IP warning accepted) is off by default", () => {
  assert.equal(getRadioInApp(), false);
  setRadioInApp(true);
  assert.equal(getRadioInApp(), true);
  setRadioInApp(false);
  assert.equal(getRadioInApp(), false);
});

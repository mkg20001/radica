import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { loadConfig, parseBridgeRooms } from "./config.js";

const TOKEN = "syt_SECRET_token_123";
const base = { MATRIX_HOMESERVER: "https://matrix.example.org/", MATRIX_ACCESS_TOKEN: TOKEN, BRIDGE_ROOMS: "privroom_a=!x:hs.org, privroom_b=#alias:hs.org:8448" };

describe("parseBridgeRooms", () => {
  it("parses pairs with comma/space separators", () => {
    assert.deepEqual(parseBridgeRooms("privroom_a=!x:hs privroom_b=#y:hs:8448,"), { rooms: { privroom_a: "!x:hs", privroom_b: "#y:hs:8448" }, errors: [] });
    assert.deepEqual(parseBridgeRooms(), { rooms: {}, errors: [] });
  });
  it("rejects bad ids and duplicates on either side", () => {
    assert.equal(parseBridgeRooms("river_a=!x:hs").errors.length, 1);
    assert.equal(parseBridgeRooms("privroom_a").errors.length, 1);
    assert.equal(parseBridgeRooms("privroom_a=x:hs").errors.length, 1);
    assert.equal(parseBridgeRooms("privroom_a=!x").errors.length, 1);
    assert.match(parseBridgeRooms("privroom_a=!x:hs,privroom_a=!y:hs").errors[0], /twice/);
    assert.match(parseBridgeRooms("privroom_a=!x:hs,privroom_b=!x:hs").errors[0], /two Radica groups/);
  });
});

// TASK-101: room version 12+ ids carry no server (MSC4291, spec v1.16 Room IDs): `!` + the create event's reference hash,
// URL-safe unpadded base64 of SHA-256 = exactly 43 characters of [A-Za-z0-9_-]. V12 is a real id from continuwuity 26.11.0.
const V12 = "!vQPsguz6Wj4nzqcBN51clSoW-L9YXlso_dE5nhJRksE";
const V12B = "!s4BrRqnc-F-dvnEYJTyHq_iKxU2bZ1CI92-kuZq3a5l";

describe("parseBridgeRooms: room version 12 ids (TASK-101)", () => {
  it("accepts a 43-character v12 id alone", () => {
    assert.equal(V12.length, 44);
    assert.deepEqual(parseBridgeRooms(`privroom_a=${V12}`), { rooms: { privroom_a: V12 }, errors: [] });
  });
  it("accepts v12 ids mixed with !id:server and #alias:server", () => {
    assert.deepEqual(parseBridgeRooms(`privroom_a=!x:hs, privroom_b=${V12} privroom_c=#y:hs:8448,privroom_d=${V12B}`), {
      rooms: { privroom_a: "!x:hs", privroom_b: V12, privroom_c: "#y:hs:8448", privroom_d: V12B },
      errors: [],
    });
  });
  it("still rejects ids that are neither !id:server nor a 43-character v12 id", () => {
    const body = V12.slice(1);
    for (const bad of [
      "!x",
      `!${body.slice(0, 42)}`,
      `!${body}A`,
      `!${body.slice(0, 42)}+`,
      `!${body.slice(0, 42)}/`,
      `!+${body.slice(1)}`,
      `!${body.slice(0, 20)}/${body.slice(21)}`,
      `!${body.slice(0, 42)}=`,
      `!${body.slice(0, 42)}.`,
      `#${body}`,
      "#alias",
      body,
      `$${body}`,
    ]) {
      const r = parseBridgeRooms(`privroom_a=${bad}`);
      assert.deepEqual(r.rooms, {}, bad);
      assert.equal(r.errors.length, 1, bad);
    }
  });
  it("catches duplicates on v12 ids", () => {
    const twice = parseBridgeRooms(`privroom_a=${V12},privroom_a=${V12B}`);
    assert.deepEqual(twice.rooms, { privroom_a: V12 });
    assert.equal(twice.errors.length, 1);
    assert.match(twice.errors[0], /privroom_a is listed twice/);
    const shared = parseBridgeRooms(`privroom_a=${V12},privroom_b=${V12}`);
    assert.deepEqual(shared.rooms, { privroom_a: V12 });
    assert.equal(shared.errors.length, 1);
    assert.match(shared.errors[0], new RegExp(`${V12} is mapped to two Radica groups`));
  });
  it("ids are case-sensitive: a v12 id differing only in case is a different room", () => {
    const lower = `!${V12.slice(1).toLowerCase()}`;
    assert.deepEqual(parseBridgeRooms(`privroom_a=${V12},privroom_b=${lower}`), { rooms: { privroom_a: V12, privroom_b: lower }, errors: [] });
  });
  it("the error text names both id forms and the alias", () => {
    const [err] = parseBridgeRooms("privroom_a=!x").errors;
    assert.match(err, /"!x" for privroom_a is not /);
    assert.match(err, /!id:server/);
    assert.match(err, /room version 12/);
    assert.match(err, /#alias:server/);
  });
});

describe("loadConfig: room version 12 ids (TASK-101)", () => {
  it("takes a v12 pair with no warnings", () => {
    const c = loadConfig({ ...base, BRIDGE_ROOMS: `privroom_a=${V12}` });
    assert.deepEqual(c.rooms, { privroom_a: V12 });
    assert.deepEqual(c.warnings, []);
  });
  it("takes v12 next to older ids and aliases with no warnings", () => {
    const c = loadConfig({ ...base, BRIDGE_ROOMS: `privroom_a=!x:hs.org, privroom_b=${V12}, privroom_c=#alias:hs.org:8448` });
    assert.deepEqual(c.rooms, { privroom_a: "!x:hs.org", privroom_b: V12, privroom_c: "#alias:hs.org:8448" });
    assert.deepEqual(c.warnings, []);
  });
  it("a too-short opaque id is still a pair-ignored warning that names the v12 form", () => {
    const c = loadConfig({ ...base, BRIDGE_ROOMS: "privroom_a=!s4BrOpaqueRoomIdV12" });
    assert.deepEqual(c.rooms, {});
    assert.match(c.warnings[0], /^BRIDGE_ROOMS: "!s4BrOpaqueRoomIdV12" for privroom_a is not .*room version 12.*, pair ignored$/);
    assert.match(c.warnings.at(-1), /BRIDGE_ROOMS is empty/);
  });
});

describe("loadConfig", () => {
  it("defaults and normalized homeserver", () => {
    const c = loadConfig(base);
    assert.equal(c.homeserver, "https://matrix.example.org");
    assert.deepEqual(c.rooms, { privroom_a: "!x:hs.org", privroom_b: "#alias:hs.org:8448" });
    assert.equal(c.pollMs, 5000);
    assert.equal(c.matrixMaxPerMin, 30);
    assert.equal(c.radicaMaxPerMin, 20);
    assert.equal(c.dataDir, "/data");
    assert.equal(c.keyFile, "/data/bridge.key");
    assert.equal(c.freenetWs, "ws://127.0.0.1:7509/v1/contract/command");
    assert.deepEqual(c.warnings, []);
    assert.equal(c.accessToken, TOKEN);
  });
  it("the token is never in output", () => {
    const c = loadConfig(base);
    assert.ok(!JSON.stringify(c).includes(TOKEN));
    assert.ok(!inspect(c, { depth: 5 }).includes(TOKEN));
    assert.ok(!Object.keys(c).includes("accessToken"));
    assert.ok(!String({ ...c }).includes(TOKEN));
  });
  it("errors list every problem and never include the token", () => {
    let err;
    try {
      loadConfig({ MATRIX_HOMESERVER: "ftp://x", MATRIX_ACCESS_TOKEN: "a b" + TOKEN, BRIDGE_ROOMS: "bad", POLL_MS: "0", FREENET_WS: "http://x" });
    } catch (e) { err = e; }
    assert.ok(err);
    for (const k of ["MATRIX_HOMESERVER", "whitespace", "POLL_MS", "FREENET_WS"]) assert.match(err.message, new RegExp(k));
    assert.doesNotMatch(err.message, /BRIDGE_ROOMS/, "a bad pair is a warning, never fatal");
    assert.ok(!err.message.includes(TOKEN));
    assert.throws(() => loadConfig({}), /MATRIX_HOMESERVER is required[\s\S]*MATRIX_ACCESS_TOKEN is required/);
    assert.throws(() => loadConfig({ ...base, MATRIX_HOMESERVER: "not a url" }), /not a valid URL/);
    assert.throws(() => loadConfig({ ...base, RADICA_MAX_PER_MIN: "1.5" }), /RADICA_MAX_PER_MIN/);
  });
  it("warnings: plain http off-host, empty rooms; localhost http is fine", () => {
    assert.match(loadConfig({ ...base, MATRIX_HOMESERVER: "http://hs.example.org" }).warnings[0], /plain http/);
    assert.deepEqual(loadConfig({ ...base, MATRIX_HOMESERVER: "http://localhost:8008" }).warnings, []);
    assert.match(loadConfig({ ...base, BRIDGE_ROOMS: "" }).warnings[0], /empty/);
  });
  it("bad BRIDGE_ROOMS pairs are warnings: the bridge still starts with the valid ones", () => {
    const name = loadConfig({ ...base, BRIDGE_ROOMS: "privroom_radica-bridge" });
    assert.deepEqual(name.rooms, {});
    assert.match(name.warnings[0], /"privroom_radica-bridge" is not a Radica group id .*Group ID from the group's Info page.*, pair ignored$/);
    assert.match(name.warnings.at(-1), /BRIDGE_ROOMS is empty/);
    const mix = loadConfig({ ...base, BRIDGE_ROOMS: "privroom_a=!x:hs.org, privroom_b=gitter, privroom_a=!y:hs.org, privroom_c=!x:hs.org" });
    assert.deepEqual(mix.rooms, { privroom_a: "!x:hs.org" });
    assert.equal(mix.warnings.length, 3);
    assert.ok(mix.warnings.every((w) => w.startsWith("BRIDGE_ROOMS: ") && w.endsWith(", pair ignored")));
    assert.ok(!mix.warnings.some((w) => /empty/.test(w)), "no empty warning while a valid pair is left");
    assert.throws(() => loadConfig({ ...base, BRIDGE_ROOMS: "bad", POLL_MS: "x" }), (e) => /POLL_MS/.test(e.message) && !/BRIDGE_ROOMS/.test(e.message));
  });
  it("custom values", () => {
    const c = loadConfig({ ...base, DATA_DIR: "/tmp/d", POLL_MS: "100", FREENET_WS: "wss://n/x" });
    assert.equal(c.keyFile, "/tmp/d/bridge.key");
    assert.equal(c.pollMs, 100);
    assert.equal(c.freenetWs, "wss://n/x");
  });
});

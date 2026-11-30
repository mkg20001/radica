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

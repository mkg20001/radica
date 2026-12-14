// Env -> bridge config (tasks/026-matrix-bridge.md). Pure: pass `process.env`, get a config or one Error listing every problem
// (bad BRIDGE_ROOMS pairs are warnings, see loadConfig).
// The access token is a non-enumerable property, so console.log / JSON.stringify of the config never print it.
import { join } from "node:path";

const RADICA_ROOM = /^privroom_[A-Za-z0-9_]+$/;
// Matrix room ids (spec v1.16+ Appendices, Room IDs; tasks/101-bridge-room-v12.md). Room versions 1-11: `!opaque:server`.
// Room version 12+ (MSC4291): no server, the id is the m.room.create event id with `!` instead of `$`, and event ids since
// room version 4 are the SHA-256 reference hash in URL-safe unpadded base64: exactly 43 characters of [A-Za-z0-9_-].
// Strict 43 on purpose: a v11 id pasted without its `:server` stays a "pair ignored" warning, not a failing join.
export const MATRIX_ROOM_ID_V12 = /^![A-Za-z0-9_-]{43}$/;
// Room id `!opaque:server` (v1-11) or alias `#local:server` (server may carry a port).
const MATRIX_ROOM_SERVER = /^[!#][^:\s,=]+:[^\s,=]+$/;
// Either form; still one RegExp so parseBridgeRooms(value, name, right, what) callers are unchanged. Ids stay opaque strings.
const MATRIX_ROOM = new RegExp(`${MATRIX_ROOM_SERVER.source}|${MATRIX_ROOM_ID_V12.source}`);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** "privroom_a=!x:server, privroom_b=#alias:server, privroom_c=!<43 chars>" -> {privroom_a: "!x:server", …}. 1:1, duplicates on either side rejected. */
export function parseBridgeRooms(value = "", name = "BRIDGE_ROOMS", right = MATRIX_ROOM, what = "a Matrix room id (!id:server, or !id for room version 12+) or alias (#alias:server)") {
  const rooms = {};
  const errors = [];
  const taken = new Set();
  for (const pair of value.split(/[,\s]+/).filter(Boolean)) {
    const eq = pair.indexOf("=");
    const radica = eq < 0 ? pair : pair.slice(0, eq);
    const remote = eq < 0 ? "" : pair.slice(eq + 1);
    if (!RADICA_ROOM.test(radica)) errors.push(`${name}: "${radica}" is not a Radica group id (privroom_…, copy the Group ID from the group's Info page)`);
    else if (!right.test(remote)) errors.push(`${name}: "${remote}" for ${radica} is not ${what}`);
    else if (radica in rooms) errors.push(`${name}: ${radica} is listed twice`);
    else if (taken.has(remote)) errors.push(`${name}: ${remote} is mapped to two Radica groups`);
    else { rooms[radica] = remote; taken.add(remote); }
  }
  return { rooms, errors };
}

export function positiveInt(env, name, fallback, errors) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) { errors.push(`${name} must be a positive integer`); return fallback; }
  return n;
}

/** Settings every bridge reads the same way (the key file is not one: bridges may share the container env). */
export function sharedConfig(env, errors) {
  const freenetWs = env.FREENET_WS || "ws://127.0.0.1:7509/v1/contract/command";
  if (!/^wss?:\/\//.test(freenetWs)) errors.push("FREENET_WS must be a ws:// or wss:// URL");
  return {
    freenetWs,
    app: env.RADICA_APP || "/v1/contract/web/Ex88TLL48HQPA6CuYQuhc2zKFjcEdUeHbreNBrfVL2Sw/",
    dataDir: env.DATA_DIR || "/data",
    logWasm: env.LOG_WASM || new URL("../../ui/src/wasm/log.wasm", import.meta.url).pathname,
    feedWasm: env.FEED_WASM || new URL("../../ui/src/wasm/contract.wasm", import.meta.url).pathname,
    pollMs: positiveInt(env, "POLL_MS", 5000, errors),
    radicaMaxPerMin: positiveInt(env, "RADICA_MAX_PER_MIN", 20, errors),
  };
}

/** @returns {{homeserver, accessToken, rooms, freenetWs, app, dataDir, keyFile, logWasm, feedWasm, pollMs, matrixMaxPerMin, radicaMaxPerMin, warnings: string[]}} */
export function loadConfig(env = process.env) {
  const errors = [];
  const warnings = [];

  let homeserver = "";
  if (!env.MATRIX_HOMESERVER) errors.push("MATRIX_HOMESERVER is required (e.g. https://matrix.example.org)");
  else {
    try {
      const u = new URL(env.MATRIX_HOMESERVER);
      if (u.protocol !== "https:" && u.protocol !== "http:") errors.push("MATRIX_HOMESERVER must be an http(s) URL");
      else {
        // The token travels in a header: plain http is only fine on the same machine / docker network.
        if (u.protocol === "http:" && !LOCAL_HOSTS.has(u.hostname)) warnings.push(`MATRIX_HOMESERVER uses plain http (${u.host}): the access token is sent unencrypted`);
        homeserver = u.origin + u.pathname.replace(/\/+$/, "");
      }
    } catch { errors.push("MATRIX_HOMESERVER is not a valid URL"); }
  }

  const accessToken = (env.MATRIX_ACCESS_TOKEN || "").trim();
  if (!accessToken) errors.push("MATRIX_ACCESS_TOKEN is required (the bot account's access token)");
  else if (/\s/.test(accessToken)) errors.push("MATRIX_ACCESS_TOKEN contains whitespace");

  // A bad pair is skipped, not fatal: the bridge must still start and print its key, the data needed to fix it.
  const { rooms, errors: roomErrors } = parseBridgeRooms(env.BRIDGE_ROOMS);
  for (const e of roomErrors) warnings.push(`${e}, pair ignored`);
  // Empty is allowed: the bridge still prints its key, so a group can add it before BRIDGE_ROOMS is filled.
  if (!Object.keys(rooms).length) warnings.push("BRIDGE_ROOMS is empty: nothing is bridged");

  const shared = sharedConfig(env, errors);
  const config = {
    homeserver,
    rooms,
    ...shared,
    keyFile: env.BRIDGE_KEY_FILE || join(shared.dataDir, "bridge.key"),
    matrixMaxPerMin: positiveInt(env, "MATRIX_MAX_PER_MIN", 30, errors),
    warnings,
  };
  if (errors.length) throw new Error(`Invalid bridge config:\n- ${errors.join("\n- ")}`);
  Object.defineProperty(config, "accessToken", { value: accessToken, enumerable: false });
  return config;
}

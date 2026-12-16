// Archive app: a compressed copy of public feeds and logs, read from the operator's own Freenet node. Read only, no key.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openLogs } from "../../attester/src/freenetLog.js";
import { appPath, RADICA_APP_PATH } from "../../ui/src/whoiam.ts";
import { RADICA_MAINTAINER } from "../../shared/protocol.js";
import { createStore } from "./store.js";

// Allow-lists: a log not named here is private and never read (inbox/, mailbox/, devices/, dm/, room/, …).
export const SHARED_LOGS = ["people", "directory", "communities", "handles", "reports", "supporters", "supporter-claims", "supporter-receipts", "poh", "ghostkeys", "delegations", "post-edits", "greenhouse"];
export const AUTHOR_LOGS = ["reactions", "blocklist", "wallets", "orto", "freetunes", "freetree", "fh", "delta", "asocial"];

const log = (...a) => console.log(new Date().toISOString(), ...a);

/** One pass over the network into `store`; `net` is openLogs() (or a stand-in). */
export async function pass(net, api, store) {
  const guard = async (what, run) => {
    if (api.closed) throw new Error("Freenet WebSocket closed");
    try {
      await run();
    } catch (e) {
      log(`[archive] ${what}:`, e.message || e);
    }
  };
  const fetchLog = (name) => guard(name, async () => {
    const entries = await net.getEntries(api, name); // null: never written, or not reachable now
    if (entries) await store.addLog(name, entries);
  });
  const fourAtATime = async (items, run) => {
    for (let i = 0; i < items.length; i += 4) await Promise.all(items.slice(i, i + 4).map(run));
  };
  // curators first: their removals apply to everything stored after
  await fetchLog(`blocklist/${RADICA_MAINTAINER}`);
  await fourAtATime(store.curators().filter((k) => k !== RADICA_MAINTAINER), (k) => fetchLog(`blocklist/${k}`));
  await fourAtATime(SHARED_LOGS, fetchLog);
  await fourAtATime(store.authors(), async (author) => {
    await guard(`feed ${author}`, async () => {
      const raw = await net.getFeed(api, author);
      if (raw) await store.addFeed(author, JSON.parse(raw));
    });
    for (const name of AUTHOR_LOGS) await fetchLog(`${name}/${author}`);
  });
  if (api.closed) throw new Error("Freenet WebSocket closed");
  store.purge();
}

async function main() {
  const env = process.env;
  const nodeWs = env.FREENET_WS || "ws://127.0.0.1:7509/v1/contract/command";
  const app = env.RADICA_APP || RADICA_APP_PATH;
  // feed certificates are checked against appPath(): another RADICA_APP would silently drop records
  if (app !== appPath()) {
    console.error(`RADICA_APP (${app}) differs from the app path certificates are checked against (${appPath()}); on a testnet set RADICA_WEB_URL to the app's URL`);
    process.exit(1);
  }
  const maxMb = Number(env.ARCHIVE_MAX_MB || 1024);
  const pollMs = Number(env.ARCHIVE_POLL_MS || 3_600_000);
  if (!(maxMb > 0) || !(pollMs > 0)) {
    console.error("ARCHIVE_MAX_MB and ARCHIVE_POLL_MS must be positive numbers");
    process.exit(1);
  }
  const dir = env.DATA_DIR || "./data/archive";
  const wasm = (name) => fileURLToPath(new URL(`../../ui/src/wasm/${name}`, import.meta.url));
  const net = await openLogs({ nodeWs, app, logWasm: env.LOG_WASM || wasm("log.wasm"), feedWasm: env.FEED_WASM || wasm("contract.wasm"), log });
  const store = createStore({ dir, app, maxBytes: maxMb * 1024 * 1024, log });
  log("[archive] storing in", resolve(dir), `(up to ${maxMb} MB)`);
  for (;;) {
    try {
      const api = await net.connect();
      log("connected to", nodeWs);
      for (;;) {
        await pass(net, api, store);
        log("[archive] pass done");
        await new Promise((r) => setTimeout(r, pollMs));
        if (api.closed) throw new Error("Freenet WebSocket closed");
      }
    } catch (e) {
      log("error, retrying in 30s:", e.message || e);
      await new Promise((r) => setTimeout(r, 30_000));
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

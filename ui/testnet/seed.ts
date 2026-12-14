// Seeds the local testnet (TASK-093) with test personas, posts, follows, comments, likes, a community and PoH entries,
// through Radica's own client code. Bundled to `.testnet/build/seed.mjs` by build.mjs; the runner (scripts/testnet.mjs) runs
//   node seed.mjs --out <.testnet/seed>        with RADICA_WEB_URL, RADICA_TESTNET_POH_KEY, RADICA_NO_MESH=1
//   node seed.mjs --seed-version               prints SEED_VERSION (the runner compares it with seeded.json)
//   node seed.mjs --directory-id               prints the directory log's instance id (base58) for RADICA_WEB_URL's app
//                                              path: what the testnet fedlink bridge mirrors (TASK-105, --fedlink)
// This process only orchestrates: each persona's phase runs in its own process (its own store, RADICA_HOME=<out>/<id>),
// phase 1 for everyone, then phase 2 with the post ids phase 1 reported, then a check by a fresh reader. On success it
// writes <out>/seeded.json and prints a summary; on any failure it exits 1 naming the step and its chat.log.
// The client code is loaded only in the step processes (dynamic import below): the orchestrator never opens a store.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseWebUrl } from "../src/nodeAddress.ts";
import { toBase58 } from "../src/base58.ts";
import { blake3 } from "@noble/hashes/blake3.js";
import logWasmUrl from "../src/wasm/log.wasm?url";
import { ACTIONS, COMMUNITY, PERSONAS, SEED_VERSION, communityId, personaPubkey } from "./personas.ts";
import { phase2Targets, validatePersonas, type PostIds } from "./seedPlan.ts";

const STEP_TIMEOUT_MS = 10 * 60_000;

interface Args {
  out?: string;
  persona?: string;
  phase?: number;
  posts?: string;
  verify?: boolean;
  seedVersion?: boolean;
  directoryId?: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${k} needs a value`);
      return x;
    };
    if (k === "--out") a.out = v();
    else if (k === "--persona") a.persona = v();
    else if (k === "--phase") a.phase = Number(v());
    else if (k === "--posts") a.posts = v();
    else if (k === "--verify") a.verify = true;
    else if (k === "--seed-version") a.seedVersion = true;
    else if (k === "--directory-id") a.directoryId = true;
    else throw new Error(`unknown option ${k}`);
  }
  return a;
}

const shortKey = (hexKey: string) => `${toBase58(Uint8Array.from(Buffer.from(hexKey, "hex"))).slice(0, 8)}…`;

/** Run one step in a child process; resolves with its last stdout line parsed as JSON. */
function step(label: string, home: string, args: string[]): Promise<unknown> {
  mkdirSync(home, { recursive: true });
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [process.argv[1], ...args], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, RADICA_HOME: home, RADICA_NO_MESH: "1" },
    });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (stdout += d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`${label} took over ${STEP_TIMEOUT_MS / 60_000} min (see ${join(home, "chat.log")})`));
    }, STEP_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(new Error(`${label} could not start: ${e.message}`));
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) return fail(new Error(`${label} failed (${signal ?? `exit ${code}`}); see ${join(home, "chat.log")}`));
      const last = stdout.trim().split(/\r?\n/).pop() ?? "";
      try {
        done(JSON.parse(last));
      } catch {
        fail(new Error(`${label} gave no result; see ${join(home, "chat.log")}`));
      }
    });
  });
}

async function orchestrate(outArg: string): Promise<void> {
  const web = process.env.RADICA_WEB_URL;
  if (!web) throw new Error("RADICA_WEB_URL is not set (the testnet Radica's contract URL)");
  const { appPath, host } = parseWebUrl(web);
  const radicaKey = appPath.split("/")[4];
  const problems = validatePersonas();
  if (problems.length) throw new Error(`the seed data is inconsistent:\n  ${problems.join("\n  ")}`);
  const out = resolve(outArg);
  mkdirSync(out, { recursive: true });
  rmSync(join(out, "seeded.json"), { force: true });
  console.log(`Seeding the testnet at ${host} (app ${radicaKey.slice(0, 8)}…)`);

  const postIds: PostIds = {};
  for (const p of PERSONAS) {
    const r = (await step(`${p.id} phase 1`, join(out, p.id), ["--persona", p.id, "--phase", "1"])) as { posts: PostIds };
    Object.assign(postIds, r.posts);
  }
  const missing = phase2Targets().filter((k) => !postIds[k]);
  if (missing.length) throw new Error(`phase 1 did not report the posts ${missing.join(", ")}`);
  const postsFile = join(out, "post-ids.json");
  writeFileSync(postsFile, JSON.stringify(postIds, null, 2));
  for (const p of PERSONAS) {
    const r = (await step(`${p.id} phase 2`, join(out, p.id), ["--persona", p.id, "--phase", "2", "--posts", postsFile])) as { posts: PostIds };
    Object.assign(postIds, r.posts);
  }
  writeFileSync(postsFile, JSON.stringify(postIds, null, 2));
  const verifyHome = join(out, "_verify");
  rmSync(verifyHome, { recursive: true, force: true }); // a fresh reader: only what the node has counts
  const counts = await step("verify", verifyHome, ["--verify"]);

  writeFileSync(join(out, "seeded.json"), JSON.stringify({ seedVersion: SEED_VERSION, radicaKey, at: new Date().toISOString(), counts }, null, 2) + "\n");
  console.log("\nTestnet seeded:");
  for (const p of PERSONAS) console.log(`  ${p.name.padEnd(18)} ${shortKey(personaPubkey(p.seed))}${p.poh ? "  PoH (test issuer)" : ""}`);
  console.log(
    `  ${ACTIONS.posts.length} posts, ${ACTIONS.comments.length} comments, ${ACTIONS.likes.length} likes, ${ACTIONS.follows.length} follows, ` +
      `community r/${COMMUNITY.slug} (${communityId(COMMUNITY.slug)}, ${COMMUNITY.members.length + 1} members)`
  );
}

/** The directory log's instance id, as `network.ts` derives a log's key: BLAKE3(BLAKE3(log.wasm) ‖ "radica/directory|<app path>"). */
async function directoryId(): Promise<string> {
  const web = process.env.RADICA_WEB_URL;
  if (!web) throw new Error("RADICA_WEB_URL is not set (the testnet Radica's contract URL)");
  const { appPath } = parseWebUrl(web);
  const code = new Uint8Array(await (await fetch(logWasmUrl)).arrayBuffer());
  const params = new TextEncoder().encode(`radica/directory|${appPath}`);
  return toBase58(blake3(new Uint8Array([...blake3(code), ...params])));
}

const args = parseArgs(process.argv.slice(2));
if (args.directoryId) {
  try {
    process.stdout.write(`${await directoryId()}\n`);
  } catch (e) {
    console.error(`seed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (args.seedVersion) {
  // the runner asks: a marker with another version means the seed data changed, so it seeds again
  process.stdout.write(`${SEED_VERSION}\n`);
} else if (args.persona || args.verify) {
  // a step: only now load the client code (it opens RADICA_HOME's store, never the default ~/.radica)
  if (!process.env.RADICA_HOME) {
    process.stderr.write("seed: a step needs RADICA_HOME (run seed.mjs without --persona/--verify)\n");
    process.exit(2);
  }
  const { workerMain } = await import("./seedWorker.ts");
  await workerMain(args);
} else {
  try {
    if (!args.out) throw new Error("usage: seed.mjs --out <dir>");
    await orchestrate(args.out);
  } catch (e) {
    console.error(`seed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

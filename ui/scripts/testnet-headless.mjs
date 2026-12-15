// The headless desktop harness's CLI (TASK-094): the testnet desktop app on its own virtual X display, never on yours.
//   node ui/scripts/testnet-headless.mjs [run] [--fresh] [--b] [--messenger] [--no-fedlink] [--port N] [--screen WxH] [--drop-storage P]… [--script f | --hold]
//   node ui/scripts/testnet-headless.mjs ctl <op> …        drive the active run (from another shell or agent step)
//   node ui/scripts/testnet-headless.mjs stop              stop the active run
// (npm run app:testnet-headless -- …, nix run .#desktop-testnet-headless -- …). Linux only.
// Exit codes: 0 ok, 1 failure (setup, a runner died, the script threw, no active run for ctl/stop), 2 refused (bad
// arguments, platform, missing tools, refused port, no display of its own, another run active), 130/143/129 on
// SIGINT/SIGTERM/SIGHUP.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HarnessError, activeRun, pidAlive, sendCtl, startHarness } from "./harness.mjs";
import { HARNESS_USAGE, harnessPaths, parseHarnessArgs, platformError } from "./harness-lib.mjs";
import { CHECKOUT_ROOT } from "./testnet-lib.mjs";

const root = CHECKOUT_ROOT;
const say = (m) => console.log(`[harness] ${m}`);
const fail = (m, code) => {
  console.error(`[harness] ${m}`);
  process.exit(code);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let o;
try {
  o = parseHarnessArgs(process.argv.slice(2), process.env);
} catch (e) {
  fail(e.message, 2);
}
if (o.cmd === "help") {
  console.log(HARNESS_USAGE);
  process.exit(0);
}
const platform = platformError(process.platform);
if (platform) fail(platform, 2);

if (o.cmd === "ctl") await ctl();
else if (o.cmd === "stop") await stopActive();
else await run();

async function ctl() {
  const cur = activeRun(root);
  if (!cur) fail("no active harness run (start one with `run --hold`)", 1);
  const socket = cur.session?.ctlSocket;
  if (!socket) fail(`the active run (${cur.run}) has no ctl socket yet: it is still starting, try again`, 1);
  const timeout = (o.ctl.op === "wait" ? o.ctl.ms : 30_000) + 30_000;
  try {
    const result = await sendCtl(socket, o.ctl, timeout);
    if (o.ctl.op === "shot") console.log(result);
    else if (result !== null && result !== undefined) console.log(JSON.stringify(result, null, o.ctl.op === "windows" ? 2 : 0));
    process.exit(0);
  } catch (e) {
    fail(`ctl ${o.ctl.op}: ${e.message}`, 1);
  }
}

async function stopActive() {
  const cur = activeRun(root);
  if (!cur) fail("no active harness run", 1);
  say(`stopping the run ${cur.run} (pid ${cur.pid})…`);
  try {
    process.kill(cur.pid, "SIGTERM");
  } catch (e) {
    fail(`cannot signal pid ${cur.pid}: ${e.message}`, 1);
  }
  const current = harnessPaths(root).current;
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (!fs.existsSync(current) || !pidAlive(cur.pid)) {
      say(`stopped; run output in ${cur.run}`);
      process.exit(0);
    }
    await sleep(200);
  }
  fail(`the run (pid ${cur.pid}) did not stop within 30 s`, 1);
}

async function run() {
  let h;
  try {
    h = await startHarness({ root, port: o.port, screen: o.screen, fresh: o.fresh, messenger: o.messenger, fedlink: o.fedlink !== false, dropStorage: o.dropStorage });
  } catch (e) {
    fail(e.message, e instanceof HarnessError ? e.exitCode : 1);
  }
  process.on("uncaughtException", (e) => {
    console.error(`[harness] ${e?.stack ?? e}`);
    void h.stop(1).finally(() => process.exit(1));
  });
  process.on("unhandledRejection", (e) => {
    console.error(`[harness] ${e?.stack ?? e}`);
    void h.stop(1).finally(() => process.exit(1));
  });
  const instances = o.b ? ["A", "B"] : ["A"];
  const failureShots = async () => {
    for (const name of instances)
      if (h.session.instances[name]?.windowId) {
        const file = await h.screenshot(name, `failure-${name}`).catch(() => null);
        if (file) say(`failure screenshot: ${file}`);
      }
    // call windows still open (TASK-095 core-10): their state is often what failed
    const open = await h.windows().catch(() => ({}));
    for (const name of instances.map((i) => `${i}-call`))
      if (open[name]) {
        const file = await h.screenshot(name, `failure-${name}`).catch(() => null);
        if (file) say(`failure screenshot: ${file}`);
      }
  };
  const finish = async (code) => {
    await h.stop(code);
    process.exit(code);
  };

  try {
    say("starting A (build, testnet node, publish, seed as needed, app): the first run compiles the app and takes a while");
    await h.startA();
    if (o.b) {
      say("starting B (attached to A's testnet)…");
      await h.startB();
    }
    for (const name of instances) {
      await h.waitForRadica(name).catch((e) => say(`warning: ${e.message} (screenshot taken anyway)`));
      say(`ready: ${await h.screenshot(name, `ready-${name}`)}`);
    }
  } catch (e) {
    console.error(`[harness] ${e.message}`);
    await failureShots();
    return finish(e instanceof HarnessError ? e.exitCode : 1);
  }

  if (o.script) {
    const file = path.resolve(process.cwd(), o.script);
    try {
      const mod = await import(pathToFileURL(file).href);
      if (typeof mod.default !== "function") throw new HarnessError(`${o.script} has no default export function (export default async (h) => { … })`);
      say(`running ${o.script}…`);
      await mod.default(h);
      say(`${o.script} passed`);
      return finish(0);
    } catch (e) {
      console.error(`[harness] ${o.script} failed: ${e?.stack ?? e}`);
      await failureShots();
      return finish(1);
    }
  }

  if (o.hold) {
    h.onRunnerExit((instance) => {
      say(`${instance}'s runner exited: stopping the run`);
      void finish(1);
    });
    console.log(
      `\n  Harness run ${h.runId} is up on display :${h.display} (port ${h.port}).\n  Run output: ${h.paths.run}\n` +
        `  Drive it:   npm run app:testnet-headless -- ctl <windows|shot|click|type|key|eval|text|wait|clicksel> …\n` +
        `  Stop it:    npm run app:testnet-headless -- stop   (or Ctrl-C / SIGTERM)\n`
    );
    setInterval(() => {}, 1 << 30); // stays up until stop, a signal or a runner exiting
    return;
  }

  return finish(0); // smoke test: up, ready screenshots, down
}

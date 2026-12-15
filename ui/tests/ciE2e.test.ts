// Run with: npm test
// TASK-097 test-1: the CI end-to-end sequence's pure helpers (scripts/ci-e2e-lib.mjs): arguments, the plan, needs,
// the pinned tools check, how a finished step is classified, the summary, the exit code and secret redaction; plus the
// Freenet tools pin (testnet/freenet-tools.json) and the e2e scripts' skip marker (testnet/e2e/lib.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CI_DIR,
  CI_USAGE,
  GRACE_MS,
  PIN_FILE,
  REDACTED,
  SECRET_ENV,
  SKIP_FILE,
  STEPS,
  CALL_STEPS,
  blockedBy,
  checkTools,
  missingStepTools,
  classify,
  exitCodeOf,
  failureLine,
  formatMs,
  newRunDir,
  parseCiArgs,
  planSteps,
  parseToolVersion,
  redact,
  renderSummary,
  secretsFrom,
  statusText,
  stepEnv,
} from "../scripts/ci-e2e-lib.mjs";
import { SKIP_FILE as LIB_SKIP_FILE, skip } from "../testnet/e2e/lib.mjs";
import { matrixE2ePaths } from "../scripts/matrix-e2e-lib.mjs";
import { scrubDir } from "../scripts/scrub.mjs";

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(UI, "..");
const PIN = JSON.parse(fs.readFileSync(path.join(ROOT, PIN_FILE), "utf8"));
const IDS = STEPS.map((s) => s.id);

// the real `--version` outputs (Reality check, byte-identical release binaries)
const FREENET_OUT = "Freenet version: 0.2.177 (725d894a545d)\n";
const FDEV_OUT = "Freenet Development Tool 0.3.339\n";

// ---------- step table ----------

test("STEPS: the planned order, ids unique, kinds and timeouts", () => {
  assert.deepEqual(IDS, [
    "tools",
    "unit",
    "build",
    "no-testnet",
    "desktop-test",
    "desktop-build",
    "e2e-signin",
    "e2e-signout",
    "e2e-two-users",
    "e2e-close-b",
    "e2e-fedi-nobridge",
    "e2e-dm-first-contact",
    "e2e-call",
    "e2e-call-matrix",
    "e2e-call-video",
    "e2e-call-devices",
    "e2e-call-hangup",
    "e2e-call-first-contact",
    "e2e-matrix",
    "e2e-fedlink",
    "no-testnet-after",
  ]);
  assert.equal(new Set(IDS).size, IDS.length);
  for (const s of STEPS) {
    assert.ok(s.kind === "required" || s.kind === "best-effort", s.id);
    assert.ok(s.timeoutMin > 0 && s.timeoutMin <= 30, s.id);
    for (const n of s.needs) assert.ok(IDS.indexOf(n) < IDS.indexOf(s.id), `${s.id} needs ${n}, which runs later`);
  }
  // only the calls and the fediverse step (TASK-105) are best-effort
  assert.deepEqual(STEPS.filter((s) => s.kind === "best-effort").map((s) => s.id), ["e2e-call", "e2e-call-matrix", "e2e-call-video", "e2e-call-devices", "e2e-call-hangup", "e2e-call-first-contact", "e2e-fedlink"]);
  assert.deepEqual(CALL_STEPS, ["e2e-call", "e2e-call-matrix", "e2e-call-video", "e2e-call-devices", "e2e-call-hangup", "e2e-call-first-contact"]);
  assert.equal(STEPS.find((s) => s.id === "tools").cmd, null);
  assert.equal(GRACE_MS, 60_000);
  assert.equal(CI_DIR, ".testnet-harness/ci");
});

test("STEPS: harness steps run the headless harness on existing e2e scripts, the first one fresh", () => {
  const harness = STEPS.filter((s) => s.harness);
  assert.deepEqual(harness.map((s) => s.id), ["e2e-signin", "e2e-signout", "e2e-two-users", "e2e-close-b", "e2e-fedi-nobridge", "e2e-dm-first-contact", "e2e-call", "e2e-call-matrix", "e2e-call-video", "e2e-call-devices", "e2e-call-hangup", "e2e-call-first-contact", "e2e-fedlink"]);
  for (const s of harness) {
    assert.deepEqual(s.cmd.slice(0, 3), ["node", "ui/scripts/testnet-headless.mjs", "run"]);
    assert.equal(s.cmd.at(-1), s.script);
    assert.ok(fs.existsSync(path.join(ROOT, s.script)), `${s.script} exists`);
    for (const n of ["build", "tools", "desktop-build"]) assert.ok(s.needs.includes(n), `${s.id} needs ${n}`);
  }
  assert.ok(harness[0].cmd.includes("--fresh"));
  for (const s of harness.slice(1)) {
    assert.ok(!s.cmd.includes("--fresh"), `${s.id} reuses the testnet`);
    // e2e-fedlink (TASK-105), e2e-fedi-nobridge (TASK-102) and e2e-signout (TASK-114) run A alone
    if (!["e2e-fedlink", "e2e-fedi-nobridge", "e2e-signout"].includes(s.id)) assert.ok(s.cmd.includes("--b"), `${s.id} starts B`);
    // TASK-102: fedlink is on by default; every harness step but e2e-fedlink keeps it off, right after `run`
    if (s.id === "e2e-fedlink") assert.ok(!s.cmd.includes("--no-fedlink") && !s.cmd.includes("--fedlink"), "e2e-fedlink proves the default");
    else {
      assert.equal(s.cmd[3], "--no-fedlink", `${s.id} runs --no-fedlink`);
      assert.ok(!s.cmd.includes("--fedlink"), s.id);
    }
  }
  const fed = STEPS.find((s) => s.id === "e2e-fedlink");
  // TASK-112: A launches without the fedlink cache and claim marker, so fedlink.mjs's clean reload proves the autostart
  assert.deepEqual(fed.cmd, ["node", "ui/scripts/testnet-headless.mjs", "run", "--drop-storage", "radica_fedlink_", "--script", "ui/testnet/e2e/fedlink.mjs"]);
  assert.ok(!fed.cmd.includes("--b"));
  // TASK-114: the sign-out step: required, A alone, right after e2e-signin (whose stored session it signs out)
  const so = STEPS.find((s) => s.id === "e2e-signout");
  assert.deepEqual(so.cmd, ["node", "ui/scripts/testnet-headless.mjs", "run", "--no-fedlink", "--script", "ui/testnet/e2e/signout-reload.mjs"]);
  assert.equal(so.script, "ui/testnet/e2e/signout-reload.mjs");
  assert.equal(so.kind, "required");
  assert.equal(so.timeoutMin, 15);
  assert.deepEqual(so.needs, STEPS.find((s) => s.id === "e2e-signin").needs);
  assert.equal(IDS.indexOf("e2e-signout"), IDS.indexOf("e2e-signin") + 1, "right after e2e-signin");
  // TASK-102: the no-bridge step: required, A alone, right after e2e-close-b, no extra tools
  const nob = STEPS.find((s) => s.id === "e2e-fedi-nobridge");
  assert.deepEqual(nob.cmd, ["node", "ui/scripts/testnet-headless.mjs", "run", "--no-fedlink", "--script", "ui/testnet/e2e/fedi-nobridge.mjs"]);
  assert.equal(nob.script, "ui/testnet/e2e/fedi-nobridge.mjs");
  assert.equal(nob.kind, "required");
  assert.equal(nob.timeoutMin, 10);
  assert.deepEqual(nob.needs, ["build", "tools", "desktop-build"]);
  assert.equal(nob.harness, true);
  assert.ok(!("tools" in nob) && !("env" in nob));
  assert.equal(IDS.indexOf("e2e-fedi-nobridge"), IDS.indexOf("e2e-close-b") + 1, "right after e2e-close-b");
  // TASK-115: first DM to a fresh inbox, live: required, A and B, right after e2e-fedi-nobridge, before e2e-call (which
  // signs B back in as Bob)
  const dfc = STEPS.find((s) => s.id === "e2e-dm-first-contact");
  assert.deepEqual(dfc.cmd, ["node", "ui/scripts/testnet-headless.mjs", "run", "--no-fedlink", "--b", "--script", "ui/testnet/e2e/dm-first-contact.mjs"]);
  assert.equal(dfc.script, "ui/testnet/e2e/dm-first-contact.mjs");
  assert.equal(dfc.kind, "required");
  assert.equal(dfc.timeoutMin, 10);
  assert.deepEqual(dfc.needs, ["build", "tools", "desktop-build"]);
  assert.equal(dfc.harness, true);
  assert.ok(!("tools" in dfc) && !("env" in dfc));
  assert.ok(!CALL_STEPS.includes("e2e-dm-first-contact"), "not a call step: required whatever RADICA_E2E_CALL_REQUIRED says");
  assert.equal(IDS.indexOf("e2e-dm-first-contact"), IDS.indexOf("e2e-fedi-nobridge") + 1, "right after e2e-fedi-nobridge");
  assert.equal(IDS.indexOf("e2e-call"), IDS.indexOf("e2e-dm-first-contact") + 1, "before e2e-call");
  // the Matrix bridge e2e starts its testnet with --no-fedlink and never passes RADICA_TESTNET_FEDLINK on
  const mx = fs.readFileSync(path.join(ROOT, "ui/scripts/matrix-bridge-e2e.mjs"), "utf8");
  assert.match(mx, /testnet\.mjs"\), "--no-app", "--no-fedlink"/);
  assert.match(mx, /childEnv\(process\.env, \{[^}]*\}, \[[^\]]*"RADICA_TESTNET_FEDLINK"/, "RADICA_TESTNET_FEDLINK dropped from the runner's env");
  assert.deepEqual(fed.tools, ["fedlink-bridge", "gotosocial"]);
  assert.ok(IDS.indexOf("e2e-fedlink") === IDS.indexOf("no-testnet-after") - 1, "right before no-testnet-after");
  assert.equal(STEPS.find((s) => s.id === "e2e-call").script, "ui/testnet/e2e/call.mjs");
  // TASK-095: the call matrix needs the debug build's fake audio device (no sound card on the harness)
  const matrix = STEPS.find((s) => s.id === "e2e-call-matrix");
  assert.equal(matrix.script, "ui/testnet/e2e/call-matrix.mjs");
  assert.deepEqual(matrix.env, { RADICA_CALL_FAKE_AUDIO: "1" });
  // TASK-096: the libp2p video call too (the native engine carries its audio)
  const video = STEPS.find((s) => s.id === "e2e-call-video");
  assert.equal(video.script, "ui/testnet/e2e/call-video.mjs");
  assert.deepEqual(video.env, { RADICA_CALL_FAKE_AUDIO: "1" });
  // TASK-106: device choice, the fake native microphones and speakers ("Fake microphone 1/2", "Fake speaker 1/2")
  const dev = STEPS.find((s) => s.id === "e2e-call-devices");
  assert.equal(dev.script, "ui/testnet/e2e/call-devices.mjs");
  assert.deepEqual(dev.env, { RADICA_CALL_FAKE_AUDIO: "1" });
  assert.equal(dev.kind, "best-effort");
  assert.equal(IDS.indexOf("e2e-call-devices"), IDS.indexOf("e2e-call-video") + 1, "after the video call");
  // TASK-103: Window release, the hang-up rounds (the native engine needs the fake audio too)
  const hangup = STEPS.find((s) => s.id === "e2e-call-hangup");
  assert.equal(hangup.script, "ui/testnet/e2e/call-hangup.mjs");
  assert.deepEqual(hangup.env, { RADICA_CALL_FAKE_AUDIO: "1" });
  assert.equal(hangup.kind, "best-effort");
  assert.equal(IDS.indexOf("e2e-call-hangup"), IDS.indexOf("e2e-call-devices") + 1, "after the device choice");
  // TASK-113: the first-contact call (B as Carol), right after the hang-up rounds, no --fresh (the pair is unused until it)
  const first = STEPS.find((s) => s.id === "e2e-call-first-contact");
  assert.equal(first.script, "ui/testnet/e2e/call-first-contact.mjs");
  assert.equal(first.kind, "best-effort");
  assert.ok(first.cmd.includes("--b") && first.cmd.includes("--no-fedlink") && !first.cmd.includes("--fresh"));
  assert.equal(IDS.indexOf("e2e-call-first-contact"), IDS.indexOf("e2e-call-hangup") + 1, "after the hang-up rounds");
  assert.deepEqual(STEPS.filter((s) => s.env).map((s) => s.id), ["e2e-call-matrix", "e2e-call-video", "e2e-call-devices", "e2e-call-hangup"], "no other step changes the environment");
  // desktop-test needs ui/dist (build.rs embeds it); the --locked cargo commands
  for (const id of ["desktop-test", "desktop-build"]) {
    const s = STEPS.find((x) => x.id === id);
    assert.ok(s.needs.includes("build"));
    assert.ok(s.cmd.includes("--locked") && s.cmd.includes("radica-desktop"));
  }
  for (const id of ["no-testnet", "no-testnet-after"]) assert.deepEqual(STEPS.find((x) => x.id === id).needs, ["build"]);
});

test("root package.json runs ci:e2e with the runner", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts["ci:e2e"], "node ui/scripts/ci-e2e.mjs");
});

// TASK-100 test-2: the Matrix bridge e2e step
test("STEPS: e2e-matrix runs the Matrix bridge e2e on the harness testnet, required, no harness, after the call", () => {
  const s = STEPS.find((x) => x.id === "e2e-matrix");
  assert.ok(s, "e2e-matrix is a step");
  assert.equal(IDS.indexOf("e2e-matrix"), IDS.indexOf("e2e-call-first-contact") + 1, "right after the call steps (e2e-call, e2e-call-matrix, e2e-call-video, e2e-call-devices, e2e-call-hangup, e2e-call-first-contact)");
  assert.equal(IDS.indexOf("e2e-fedlink"), IDS.indexOf("e2e-matrix") + 1, "right before e2e-fedlink (TASK-105), then no-testnet-after");
  assert.equal(s.kind, "required");
  assert.deepEqual([...s.needs].sort(), ["build", "tools"]);
  assert.ok(!s.needs.includes("desktop-build"), "no desktop app, no display");
  assert.deepEqual(s.cmd, ["node", "ui/scripts/matrix-bridge-e2e.mjs"]);
  assert.equal(s.script, "ui/scripts/matrix-bridge-e2e.mjs");
  assert.ok(fs.existsSync(path.join(ROOT, s.script)), `${s.script} exists`);
  assert.ok(!s.cmd.includes("--fresh"), "reuses the harness testnet the harness steps left");
  assert.equal(s.timeoutMin, 15);
  assert.equal(s.testnet, true);
  assert.equal(s.runs, ".testnet-harness/matrix/runs");
  assert.ok(!s.harness, "not a harness step (no Xvfb, no Linux-only preset)");
  assert.match(s.title, /Matrix/);
  // the runs dir is the one the e2e script writes (matrix-e2e-lib.mjs)
  assert.equal(path.relative(ROOT, matrixE2ePaths(ROOT).runs), s.runs);
  // e2e-matrix is the only step with explicit testnet/runs fields (harness steps imply both)
  assert.deepEqual(STEPS.filter((x) => x.testnet || x.runs).map((x) => x.id), ["e2e-matrix"]);
  assert.ok(CI_USAGE.includes("e2e-matrix"));
});

test("planSteps: e2e-matrix has no platform preset (darwin/win32, local or CI), unlike the harness steps", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    for (const ci of [false, true]) {
      const s = planSteps(STEPS, { platform, ci }).find((x) => x.id === "e2e-matrix");
      assert.equal(s.preset, null, `${platform} ci=${ci}`);
      assert.equal(s.kind, "required");
    }
  }
  // the call's opt-in does not touch it
  assert.equal(planSteps(STEPS, { env: { RADICA_E2E_CALL_REQUIRED: "1" } }).find((x) => x.id === "e2e-matrix").kind, "required");
  // --only keeps it runnable alone with what it needs
  assert.deepEqual(planSteps(STEPS, { only: ["e2e-matrix", "build", "tools"] }).map((s) => s.id), ["tools", "build", "e2e-matrix"]);
});

test("blockedBy: e2e-matrix waits for build and tools, not for the desktop or harness steps", () => {
  const s = STEPS.find((x) => x.id === "e2e-matrix");
  const done = (ids) => ids.map((id) => ({ id, status: "passed" }));
  const plan = planSteps(STEPS).map((x) => x.id);
  // the harness steps and the desktop ones failed: e2e-matrix still runs
  const others = ["desktop-test", "desktop-build", "e2e-signin", "e2e-two-users", "e2e-close-b"].map((id) => ({ id, status: "failed" }));
  assert.equal(blockedBy(s, [...done(["tools", "build"]), ...others, { id: "e2e-call", status: "failed (best-effort)" }], plan), null);
  assert.deepEqual(blockedBy(s, done(["tools"]), plan), { status: "not run", reason: "build has not run" });
  assert.deepEqual(blockedBy(s, [{ id: "tools", status: "passed" }, { id: "build", status: "failed" }], plan), { status: "not run", reason: "build failed" });
  // run alone (--only e2e-matrix): its needs are outside the plan and count as done
  assert.equal(blockedBy(s, [], ["e2e-matrix"]), null);
});

test("root package.json runs e2e:matrix with the Matrix bridge e2e", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts["e2e:matrix"], "node ui/scripts/matrix-bridge-e2e.mjs");
});

test("ci-e2e.mjs: run dir, skip file and scrub for step.runs; node kill and log copy for step.testnet", () => {
  const src = fs.readFileSync(path.join(UI, "scripts/ci-e2e.mjs"), "utf8");
  assert.match(src, /import \{ scrubDir \} from "\.\/scrub\.mjs"/);
  assert.ok(!/function scrubDir/.test(src), "scrubDir lives in scrub.mjs only");
  assert.match(src, /step\.harness \? H\.runs : step\.runs \?/);
  assert.match(src, /if \(step\.harness \|\| step\.testnet\) killHarnessNode\(\)/);
  assert.match(src, /if \(step\.harness \|\| step\.testnet\) \{\s*copyNodeLogs\(step\.id\)/);
});

test("e2e workflow: runs on bridge changes and uploads the Matrix runs", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/e2e.yml"), "utf8");
  for (const p of ["bridge-matrix/**", "shared/**", "attester/src/**", "attester/package*.json", "donate-app/src/**"]) {
    assert.ok(wf.includes(`"${p}"`), `paths has ${p}`);
  }
  assert.ok(wf.includes(".testnet-harness/matrix/runs/"), "artifact path");
  assert.ok(wf.includes("npm ci --prefix attester"), "the bridge needs attester/node_modules");
});

// ---------- arguments ----------

test("parseCiArgs: defaults and flags", () => {
  const none = { only: null, skip: [], list: false, help: false };
  assert.deepEqual(parseCiArgs([]), none);
  assert.deepEqual(parseCiArgs(["--list"]), { ...none, list: true });
  assert.deepEqual(parseCiArgs(["--help"]), { ...none, help: true });
  assert.deepEqual(parseCiArgs(["-h"]), { ...none, help: true });
  assert.deepEqual(parseCiArgs(["--only", "tools,unit"]).only, ["tools", "unit"]);
  assert.deepEqual(parseCiArgs(["--only=tools, build ,"]).only, ["tools", "build"]);
  assert.deepEqual(parseCiArgs(["--only", "tools", "--only=unit"]).only, ["tools", "unit"]);
  assert.deepEqual(parseCiArgs(["--skip", "e2e-call", "--skip=unit"]).skip, ["e2e-call", "unit"]);
  assert.deepEqual(parseCiArgs(["--only", "a"], ["a", "b"]).only, ["a"]);
});

test("parseCiArgs: errors (unknown flag, missing list, unknown step)", () => {
  for (const [argv, re] of [
    [["--bogus"], /unknown option --bogus/],
    [["run"], /unknown option run/],
    [["--list=1"], /unknown option --list=/],
    [["--only"], /--only needs a comma-separated list/],
    [["--only="], /--only needs a comma-separated list/],
    [["--only", ","], /--only needs a comma-separated list/],
    [["--only", "--list"], /--only needs a comma-separated list/],
    [["--skip"], /--skip needs a comma-separated list/],
    [["--only", "nope"], /unknown step nope \(steps: tools, unit/],
    [["--skip", "nope,also"], /unknown steps nope, also/],
  ]) {
    assert.throws(() => parseCiArgs(argv), re, argv.join(" "));
  }
  // the usage text comes along with a bad flag
  assert.throws(() => parseCiArgs(["--x"]), (e) => e.message.includes(CI_USAGE));
  for (const id of IDS) assert.ok(CI_USAGE.includes(id));
});

// ---------- plan ----------

test("planSteps: everything on Linux, nothing preset, needs copied", () => {
  const plan = planSteps(STEPS, { platform: "linux" });
  assert.deepEqual(plan.map((s) => s.id), IDS);
  assert.ok(plan.every((s) => s.preset === null));
  assert.equal(plan.find((s) => s.id === "e2e-call").kind, "best-effort");
  // a copy: editing the plan's needs leaves STEPS alone
  plan[2].needs.push("x");
  assert.deepEqual(STEPS[2].needs, []);
  assert.deepEqual(planSteps().map((s) => s.id), IDS);
});

test("planSteps: --only / --skip drop steps and keep the order", () => {
  assert.deepEqual(planSteps(STEPS, { only: ["e2e-call", "tools", "build"] }).map((s) => s.id), ["tools", "build", "e2e-call"]);
  assert.deepEqual(
    planSteps(STEPS, { skip: ["e2e-call", "unit"] }).map((s) => s.id),
    IDS.filter((i) => i !== "e2e-call" && i !== "unit")
  );
  assert.deepEqual(planSteps(STEPS, { only: ["tools", "unit"], skip: ["unit"] }).map((s) => s.id), ["tools"]);
  assert.deepEqual(planSteps(STEPS, { only: [] }), []);
});

test("planSteps: non-Linux harness steps skipped locally, failed in CI", () => {
  for (const platform of ["darwin", "win32"]) {
    const local = planSteps(STEPS, { platform });
    for (const s of local) {
      if (s.harness) assert.deepEqual(s.preset, { status: "skipped", reason: "harness is Linux only" }, s.id);
      else assert.equal(s.preset, null, s.id);
    }
    const ci = planSteps(STEPS, { platform, ci: true });
    for (const s of ci) {
      if (s.harness) assert.deepEqual(s.preset, { status: "failed", reason: "harness is Linux only (CI must run on Linux)" }, s.id);
      else assert.equal(s.preset, null, s.id);
    }
  }
  assert.ok(planSteps(STEPS, { platform: "linux", ci: true }).every((s) => s.preset === null));
});

test("planSteps: RADICA_E2E_CALL_REQUIRED=1 (only exactly \"1\") makes every call step required", () => {
  for (const id of ["e2e-call", "e2e-call-matrix", "e2e-call-video", "e2e-call-devices", "e2e-call-hangup", "e2e-call-first-contact"]) {
    const kind = (env) => planSteps(STEPS, { env }).find((s) => s.id === id).kind;
    assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "1" }), "required", id);
    assert.equal(kind({}), "best-effort", id);
    assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "0" }), "best-effort", id);
    assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "" }), "best-effort", id);
    assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "true" }), "best-effort", id);
  }
  // nothing else changes kind: the fediverse step stays best-effort
  const req = planSteps(STEPS, { env: { RADICA_E2E_CALL_REQUIRED: "1" } });
  assert.deepEqual(req.filter((s) => s.kind !== "required").map((s) => s.id), ["e2e-fedlink"]);
});

test("missingStepTools / planSteps hasTool: e2e-fedlink skipped outside the e2e-fedlink shell (TASK-105)", () => {
  const fed = STEPS.find((s) => s.id === "e2e-fedlink");
  const why = "fedlink-bridge/gotosocial not in this shell (RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e, or nix develop .#e2e-fedlink / nix develop .#testnet)";
  assert.equal(missingStepTools(fed), null, "default: every tool present");
  assert.equal(missingStepTools(fed, () => true), null);
  assert.equal(missingStepTools(fed, () => false), why);
  assert.match(missingStepTools(fed, (t) => t !== "gotosocial"), /^gotosocial not in this shell/);
  assert.equal(missingStepTools(STEPS.find((s) => s.id === "e2e-call"), () => false), null, "a step without tools never misses any");
  // only e2e-fedlink names tools
  assert.deepEqual(STEPS.filter((s) => s.tools).map((s) => s.id), ["e2e-fedlink"]);
  // outside the shell: preset skipped (best-effort), every other step untouched
  const plan = planSteps(STEPS, { hasTool: (t) => !["fedlink-bridge", "gotosocial"].includes(t) });
  for (const s of plan) assert.deepEqual(s.preset, s.id === "e2e-fedlink" ? { status: "skipped", reason: why } : null, s.id);
  // the default hasTool leaves every preset null (as before TASK-105)
  assert.ok(planSteps(STEPS).every((s) => s.preset === null));
  // off Linux the platform reason wins over the tools
  assert.deepEqual(planSteps(STEPS, { platform: "darwin", hasTool: () => false }).find((s) => s.id === "e2e-fedlink").preset, { status: "skipped", reason: "harness is Linux only" });
  // a required step with missing tools would fail, not skip
  const req = planSteps([{ ...fed, kind: "required" }], { hasTool: () => false });
  assert.deepEqual(req[0].preset, { status: "failed", reason: why });
  // the CI job's selection
  assert.deepEqual(planSteps(STEPS, { only: ["tools", "build", "desktop-build", "e2e-fedlink"] }).map((s) => s.id), ["tools", "build", "desktop-build", "e2e-fedlink"]);
  assert.match(CI_USAGE, /RADICA_E2E_SHELL=e2e-fedlink/);
  assert.match(CI_USAGE, /--no-fedlink except e2e-fedlink/);
  // the main job's selection (TASK-102 test-5): the no-bridge step runs in the plain e2e shell, nothing preset
  const main = planSteps(STEPS, { only: ["tools", "build", "desktop-build", "e2e-signin", "e2e-fedi-nobridge", "e2e-matrix"], hasTool: (t) => !["fedlink-bridge", "gotosocial"].includes(t) });
  assert.deepEqual(main.map((s) => [s.id, s.kind, s.preset]), [["tools", "required", null], ["build", "required", null], ["desktop-build", "required", null], ["e2e-signin", "required", null], ["e2e-fedi-nobridge", "required", null], ["e2e-matrix", "required", null]]);
});

test("stepEnv: the runner's environment plus the step's own, which wins; untouched without one", () => {
  const base = { PATH: "/bin", RADICA_CALL_FAKE_AUDIO: "0", HOME: "/h" };
  const matrix = STEPS.find((s) => s.id === "e2e-call-matrix");
  assert.deepEqual(stepEnv(matrix, base), { PATH: "/bin", RADICA_CALL_FAKE_AUDIO: "1", HOME: "/h" });
  assert.deepEqual(base.RADICA_CALL_FAKE_AUDIO, "0", "the base is not changed");
  const call = STEPS.find((s) => s.id === "e2e-call");
  assert.deepEqual(stepEnv(call, base), base);
  assert.notEqual(stepEnv(call, base), base, "a copy");
  assert.deepEqual(stepEnv(null, base), base);
});

// ---------- needs ----------

test("blockedBy: a need in the plan must have passed; outside the plan it counts as done", () => {
  const two = STEPS.find((s) => s.id === "e2e-two-users");
  const all = IDS;
  const ok = (id) => ({ id, status: "passed" });
  assert.equal(blockedBy(two, [ok("tools"), ok("build"), ok("desktop-build")], all), null);
  assert.deepEqual(blockedBy(two, [ok("build"), { id: "tools", status: "failed" }, ok("desktop-build")], all), {
    status: "not run",
    reason: "tools failed",
  });
  // the first need in the step's order that blocks it
  assert.deepEqual(blockedBy(two, [{ id: "build", status: "failed" }, { id: "tools", status: "failed" }], all), {
    status: "not run",
    reason: "build failed",
  });
  assert.deepEqual(blockedBy(two, [ok("build"), { id: "tools", status: "skipped" }], all), {
    status: "not run",
    reason: "tools was skipped",
  });
  for (const status of ["failed (best-effort)", "not run"]) {
    assert.deepEqual(blockedBy(two, [ok("build"), ok("tools"), { id: "desktop-build", status }], all), {
      status: "not run",
      reason: "desktop-build failed",
    });
  }
  assert.deepEqual(blockedBy(two, [ok("build"), ok("tools")], all), { status: "not run", reason: "desktop-build has not run" });
  // --only e2e-call: its needs are outside the plan
  assert.equal(blockedBy(STEPS.find((s) => s.id === "e2e-call"), [], ["e2e-call"]), null);
  assert.deepEqual(blockedBy(STEPS.find((s) => s.id === "e2e-call"), [{ id: "tools", status: "failed" }], ["tools", "e2e-call"]), {
    status: "not run",
    reason: "tools failed",
  });
  assert.equal(blockedBy(STEPS[0], [], all), null);
});

// ---------- tools ----------

test("parseToolVersion: the real outputs and variants", () => {
  assert.equal(parseToolVersion("freenet", FREENET_OUT), "0.2.177");
  assert.equal(parseToolVersion("fdev", FDEV_OUT), "0.3.339");
  assert.equal(parseToolVersion("freenet", "noise\nFreenet version: v0.2.178-rc1 (abc)\n"), "0.2.178-rc1");
  assert.equal(parseToolVersion("fdev", "Freenet Development Tool v0.3.340"), "0.3.340");
  // the other tool's line is not taken
  assert.equal(parseToolVersion("freenet", FDEV_OUT), null);
  assert.equal(parseToolVersion("fdev", FREENET_OUT), null);
  assert.equal(parseToolVersion("freenet", ""), null);
  assert.equal(parseToolVersion("freenet", undefined), null);
  assert.equal(parseToolVersion("fdev", "error: no such command"), null);
  assert.throws(() => parseToolVersion("cargo", "cargo 1.0"), /unknown tool cargo/);
});

test("checkTools: the pin's versions pass (objects or plain strings, version on stderr)", () => {
  assert.deepEqual(
    checkTools({ freenet: { code: 0, stdout: FREENET_OUT }, fdev: { code: 0, stdout: FDEV_OUT } }, PIN),
    { ok: true, versions: { freenet: "0.2.177", fdev: "0.3.339" }, problems: [] }
  );
  assert.equal(checkTools({ freenet: FREENET_OUT, fdev: FDEV_OUT }, PIN).ok, true);
  assert.equal(checkTools({ freenet: { code: 0, stdout: "", stderr: FREENET_OUT }, fdev: FDEV_OUT }, PIN).ok, true);
});

test("checkTools: mismatch, missing, nonzero, no version: each names the pin file", () => {
  const wrong = checkTools({ freenet: "Freenet version: 0.2.170 (deadbeef)", fdev: FDEV_OUT }, PIN);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.versions.freenet, "0.2.170");
  assert.equal(wrong.problems.length, 1);
  assert.match(wrong.problems[0], /^freenet is 0\.2\.170, the pin \(ui\/testnet\/freenet-tools\.json\) wants 0\.2\.177/);

  const missing = checkTools({ freenet: { missing: true } }, PIN);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.versions, { freenet: null, fdev: null });
  assert.equal(missing.problems.length, 2, "fdev absent from outputs counts as missing too");
  for (const p of missing.problems) {
    assert.match(p, / not found \(pinned in ui\/testnet\/freenet-tools\.json\)/);
    assert.match(p, /nix develop \.#e2e/);
  }
  assert.equal(checkTools(undefined, PIN).problems.length, 2);

  const crashed = checkTools({ freenet: { code: 127, stdout: "", stderr: "boom" }, fdev: FDEV_OUT }, PIN);
  assert.match(crashed.problems[0], /^freenet --version exited 127 \(pinned in ui\/testnet\/freenet-tools\.json\)/);

  const silent = checkTools({ freenet: { code: 0, stdout: "something else\nmore" }, fdev: { code: 0, stdout: "" } }, PIN);
  assert.equal(silent.problems.length, 2);
  assert.match(silent.problems[0], /^freenet --version printed no version \(something else; pinned in ui\/testnet\/freenet-tools\.json\)/);
  assert.match(silent.problems[1], /^fdev --version printed no version \(nothing; pinned in /);

  const fdevOld = checkTools({ freenet: FREENET_OUT, fdev: "Freenet Development Tool 0.3.300" }, PIN);
  assert.match(fdevOld.problems[0], /^fdev is 0\.3\.300, the pin \(ui\/testnet\/freenet-tools\.json\) wants 0\.3\.339/);
});

// ---------- pin file ----------

test("pin file: valid JSON, four systems, url parts and sha256 for each tool", () => {
  assert.equal(PIN_FILE, "ui/testnet/freenet-tools.json");
  assert.match(PIN.version, /^\d+\.\d+\.\d+$/);
  assert.match(PIN.fdevVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(PIN.tag, `v${PIN.version}`);
  assert.equal(PIN.base, `https://github.com/freenet/freenet-core/releases/download/${PIN.tag}/`);
  const triple = {
    "x86_64-linux": "x86_64-unknown-linux-musl",
    "aarch64-linux": "aarch64-unknown-linux-musl",
    "x86_64-darwin": "x86_64-apple-darwin",
    "aarch64-darwin": "aarch64-apple-darwin",
  };
  assert.deepEqual(Object.keys(PIN.assets).sort(), Object.keys(triple).sort());
  const hashes = new Set();
  for (const [system, tools] of Object.entries(PIN.assets)) {
    assert.deepEqual(Object.keys(tools).sort(), ["fdev", "freenet"], system);
    for (const [tool, a] of Object.entries(tools)) {
      assert.equal(a.file, `${tool}-${triple[system]}.tar.gz`, `${system} ${tool}`);
      assert.match(a.sha256, /^[0-9a-f]{64}$/, `${system} ${tool}`);
      // a URL the flake can fetch
      const url = new URL(PIN.base + a.file);
      assert.equal(url.protocol, "https:");
      assert.equal(url.host, "github.com");
      hashes.add(a.sha256);
    }
  }
  assert.equal(hashes.size, 8, "every asset has its own hash");
  // the hashes the Reality check verified against SHA256SUMS.txt
  assert.equal(PIN.assets["x86_64-linux"].freenet.sha256, "d3778f3a80ff913ab5c34772689aa3c91098de8f2e8549df473d46aa2a58479d");
  assert.equal(PIN.assets["x86_64-linux"].fdev.sha256, "55dde5a438fd9d00c63e559ec5e6c7ab6ca6d2b59f9d3350515dc7438a368590");
});

test("pin file: its versions are what parseToolVersion reads from the tools, so checkTools accepts them", () => {
  const out = { freenet: `Freenet version: ${PIN.version} (725d894a545d)`, fdev: `Freenet Development Tool ${PIN.fdevVersion}` };
  assert.equal(parseToolVersion("freenet", out.freenet), PIN.version);
  assert.equal(parseToolVersion("fdev", out.fdev), PIN.fdevVersion);
  assert.equal(parseToolVersion("freenet", FREENET_OUT), PIN.version);
  assert.equal(parseToolVersion("fdev", FDEV_OUT), PIN.fdevVersion);
  assert.equal(checkTools(out, PIN).ok, true);
});

test("pin file: git-tracked and read by the flake", () => {
  const flake = fs.readFileSync(path.join(ROOT, "flake.nix"), "utf8");
  assert.ok(flake.includes("freenet-tools.json"), "flake.nix reads the pin");
  assert.match(flake, /freenet-bin/);
  assert.match(flake, /fdev-bin/);
  assert.match(flake, /ci-e2e/);
  // flakes only see tracked files (skipped outside a git checkout, e.g. a source tarball)
  let tracked;
  try {
    tracked = execFileSync("git", ["-C", ROOT, "ls-files", "--error-unmatch", PIN_FILE], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e.code === "ENOENT" || /not a git repository/.test(String(e.stderr))) return;
    throw new Error(`${PIN_FILE} is not git-tracked: ${e.stderr}`);
  }
  assert.equal(tracked.trim(), PIN_FILE);
});

// ---------- classification ----------

test("classify: passed, failed, best-effort failure", () => {
  assert.deepEqual(classify({ kind: "required", code: 0 }), { status: "passed", reason: "" });
  assert.deepEqual(classify({ kind: "best-effort", code: 0 }), { status: "passed", reason: "" });
  assert.deepEqual(classify({ kind: "required", code: 1, lastLine: "[harness] script failed: boom" }), {
    status: "failed",
    reason: "[harness] script failed: boom (exit 1)",
  });
  assert.deepEqual(classify({ kind: "required", code: 2 }), { status: "failed", reason: "exit 2" });
  assert.deepEqual(classify({ kind: "best-effort", code: 1, lastLine: "[harness] script failed: no ring" }), {
    status: "failed (best-effort)",
    reason: "[harness] script failed: no ring (exit 1)",
  });
});

test("classify: skip file (best-effort → skipped, required → failed)", () => {
  const skipReason = "A: rtc-node not running after 1 s";
  assert.deepEqual(classify({ kind: "best-effort", code: 1, skipReason }), { status: "skipped", reason: skipReason });
  assert.deepEqual(classify({ kind: "required", code: 1, skipReason }), { status: "failed", reason: `skipped: ${skipReason}` });
  // exit 0 wins over a stray skip file
  assert.deepEqual(classify({ kind: "best-effort", code: 0, skipReason }), { status: "passed", reason: "" });
});

test("classify: timeout and signal", () => {
  assert.deepEqual(classify({ kind: "required", code: null, signal: "SIGTERM", timedOut: true, timeoutMin: 15 }), {
    status: "failed",
    reason: "timed out after 15 min",
  });
  assert.deepEqual(classify({ kind: "best-effort", code: null, timedOut: true, timeoutMin: 12 }), {
    status: "failed (best-effort)",
    reason: "timed out after 12 min",
  });
  // a timeout beats a skip file and exit 0
  assert.equal(classify({ kind: "best-effort", code: 0, timedOut: true, timeoutMin: 1, skipReason: "x" }).reason, "timed out after 1 min");
  assert.equal(classify({ kind: "required", code: null, timedOut: true }).reason, "timed out after ? min");
  assert.deepEqual(classify({ kind: "required", code: null, signal: "SIGKILL" }), { status: "failed", reason: "killed by SIGKILL" });
  // code 0 with a signal is not a pass
  assert.deepEqual(classify({ kind: "required", code: 0, signal: "SIGTERM", lastLine: "x" }), {
    status: "failed",
    reason: "x (killed by SIGTERM)",
  });
  assert.deepEqual(classify({ kind: "best-effort", code: null, signal: "SIGINT" }), {
    status: "failed (best-effort)",
    reason: "killed by SIGINT",
  });
});

test("failureLine: last harness failure line, else a tagged line, else the last line; ANSI stripped, capped", () => {
  const out = [
    "[harness] starting",
    "[harness] script failed: first",
    "\x1b[31m[harness] script failed: second\x1b[0m",
    "[testnet] node stopped",
    "trailing noise",
    "",
  ].join("\n");
  assert.equal(failureLine(out), "[harness] script failed: second");
  assert.equal(failureLine("x\n[testnet] node exited 1\ny\n"), "[testnet] node exited 1");
  assert.equal(failureLine("check-no-testnet: found keys\nmore"), "check-no-testnet: found keys");
  assert.equal(failureLine("a\r\nlast one\r\n\r\n"), "last one");
  assert.equal(failureLine(""), "");
  assert.equal(failureLine(undefined), "");
  const long = failureLine("x".repeat(500));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith("…"));
});

// ---------- run dirs ----------

test("newRunDir: the new entry (the latest if several), null if none", () => {
  assert.equal(newRunDir(["2026-12-13T10-00-00"], ["2026-12-13T10-00-00", "2026-12-13T10-05-00"]), "2026-12-13T10-05-00");
  assert.equal(newRunDir([], ["b-run", "a-run", "c-run"]), "c-run");
  assert.equal(newRunDir(["a"], ["a"]), null);
  assert.equal(newRunDir([], []), null);
  // a vanished entry is not new
  assert.equal(newRunDir(["a", "b"], ["b"]), null);
});

// ---------- summary ----------

const RESULTS = [
  { id: "tools", title: "Pinned freenet and fdev", kind: "required", status: "passed", reason: "", ms: 850, run: null },
  { id: "unit", title: "UI unit tests", kind: "required", status: "passed", reason: "", ms: 11_900, run: null },
  {
    id: "e2e-signin",
    title: "E2E: sign in | Alice",
    kind: "required",
    status: "failed",
    reason: "[harness] script failed: line1\nline2 (exit 1)",
    ms: 245_000,
    run: "2026-12-13T10-00-00",
  },
  { id: "e2e-two-users", title: "E2E: two users", kind: "required", status: "not run", reason: "e2e-signin failed", ms: 0, run: null },
  { id: "e2e-call", title: "E2E: call", kind: "best-effort", status: "skipped", reason: "A: rtc-node not running after 1 s", ms: 3000, run: "r2" },
];

test("renderSummary: verdict, counts, one row per step, reasons and run dirs, cells escaped", () => {
  const md = renderSummary(RESULTS);
  const lines = md.split("\n");
  assert.equal(lines[0], "## E2E (ci:e2e): failed");
  assert.equal(lines[2], "2 passed, 1 failed, 0 failed (best-effort), 1 skipped, 1 not run.");
  assert.ok(md.includes("| Step | Result | Time | Run dir |"));
  const rows = lines.filter((l) => l.startsWith("| `"));
  assert.equal(rows.length, RESULTS.length);
  assert.equal(rows[0], "| `tools` Pinned freenet and fdev | passed | 850 ms |  |");
  assert.equal(rows[1], "| `unit` UI unit tests | passed | 11.9 s |  |");
  // newline → space, pipe escaped
  assert.equal(
    rows[2],
    "| `e2e-signin` E2E: sign in \\| Alice | failed: [harness] script failed: line1 line2 (exit 1) | 4 min 05 s | `2026-12-13T10-00-00` |"
  );
  assert.ok(rows[3].includes("| not run: e2e-signin failed |"));
  assert.ok(rows[4].startsWith("| `e2e-call` E2E: call _(best-effort)_ | skipped: A: rtc-node not running after 1 s | 3.0 s | `r2` |"));
  assert.ok(md.endsWith("\n"));
});

test("renderSummary: passed run, custom title, interrupted", () => {
  const green = RESULTS.slice(0, 2).concat({ ...RESULTS[4], status: "failed (best-effort)", reason: "no ring" });
  const md = renderSummary(green, { title: "E2E" });
  assert.ok(md.startsWith("## E2E: passed\n"));
  assert.ok(md.includes("2 passed, 0 failed, 1 failed (best-effort), 0 skipped, 0 not run."));
  assert.ok(renderSummary(green, { interrupted: "SIGTERM" }).startsWith("## E2E (ci:e2e): interrupted (SIGTERM)\n"));
  assert.ok(renderSummary([]).includes("0 passed, 0 failed"));
});

test("statusText and formatMs", () => {
  assert.equal(statusText({ status: "passed", reason: "" }), "passed");
  assert.equal(statusText({ status: "skipped", reason: "why" }), "skipped: why");
  assert.equal(statusText({ status: "failed (best-effort)", reason: "x" }), "failed (best-effort): x");
  assert.equal(formatMs(0), "0 ms");
  assert.equal(formatMs(999.4), "999 ms");
  assert.equal(formatMs(1000), "1.0 s");
  assert.equal(formatMs(59_949), "59.9 s");
  assert.equal(formatMs(60_000), "1 min 00 s");
  assert.equal(formatMs(3_725_000), "62 min 05 s");
  assert.equal(formatMs(-1), "");
  assert.equal(formatMs(NaN), "");
  assert.equal(formatMs(undefined), "");
});

// ---------- exit code ----------

test("exitCodeOf: a required failure or not run → 1; best-effort failures and skips → 0", () => {
  const r = (kind, status) => ({ id: "x", kind, status });
  assert.equal(exitCodeOf([]), 0);
  assert.equal(exitCodeOf([r("required", "passed"), r("best-effort", "failed (best-effort)")]), 0);
  assert.equal(exitCodeOf([r("required", "passed"), r("best-effort", "skipped")]), 0);
  assert.equal(exitCodeOf([r("required", "skipped")]), 0, "a non-Linux local skip does not fail the run");
  assert.equal(exitCodeOf([r("required", "passed"), r("required", "failed")]), 1);
  assert.equal(exitCodeOf([r("required", "not run")]), 1);
  // a best-effort step classified as required (RADICA_E2E_CALL_REQUIRED) fails the run
  const required = planSteps(STEPS, { only: ["e2e-call"], env: { RADICA_E2E_CALL_REQUIRED: "1" } })[0];
  const c = classify({ kind: required.kind, code: 1, lastLine: "no ring" });
  assert.equal(exitCodeOf([{ id: "e2e-call", kind: required.kind, ...c }]), 1);
  const be = planSteps(STEPS, { only: ["e2e-call"] })[0];
  const c2 = classify({ kind: be.kind, code: 1, lastLine: "no ring" });
  assert.equal(exitCodeOf([{ id: "e2e-call", kind: be.kind, ...c2 }]), 0);
  assert.equal(exitCodeOf([RESULTS[0], RESULTS[4]]), 0);
  assert.equal(exitCodeOf(RESULTS), 1);
});

// ---------- secrets ----------

test("secretsFrom: only RADICA_GITHUB_TOKEN, non-empty, raw and trimmed, longest first", () => {
  assert.deepEqual(SECRET_ENV, ["RADICA_GITHUB_TOKEN"]);
  assert.deepEqual(secretsFrom({}), []);
  assert.deepEqual(secretsFrom(undefined), []);
  assert.deepEqual(secretsFrom({ RADICA_GITHUB_TOKEN: "" }), []);
  assert.deepEqual(secretsFrom({ RADICA_GITHUB_TOKEN: "   " }), []);
  assert.deepEqual(secretsFrom({ GITHUB_TOKEN: "ghs_plain" }), [], "plain GITHUB_TOKEN is not ours");
  assert.deepEqual(secretsFrom({ RADICA_GITHUB_TOKEN: "ghs_abc" }), ["ghs_abc"]);
  assert.deepEqual(secretsFrom({ RADICA_GITHUB_TOKEN: " ghs_abc\n" }), [" ghs_abc\n", "ghs_abc"]);
});

test("redact: every occurrence replaced, other text untouched", () => {
  const secrets = secretsFrom({ RADICA_GITHUB_TOKEN: "ghs_SeCrEt123" });
  assert.equal(redact("Bearer ghs_SeCrEt123 and ghs_SeCrEt123", secrets), `Bearer ${REDACTED} and ${REDACTED}`);
  assert.equal(redact("nothing here", secrets), "nothing here");
  assert.equal(redact("ghs_SeCrEt12", secrets), "ghs_SeCrEt12", "a prefix is not the secret");
  assert.equal(redact(undefined, secrets), "");
  assert.equal(redact("abc", []), "abc");
  assert.equal(redact("abc", [""]), "abc", "an empty secret does not blow up the text");
  // regex metacharacters are literal
  assert.equal(redact("x a.b*c y", ["a.b*c"]), `x ${REDACTED} y`);
  assert.equal(redact("x aXbbbc y", ["a.b*c"]), "x aXbbbc y");
  // longest first: a secret containing another is replaced whole
  const both = secretsFrom({ RADICA_GITHUB_TOKEN: " tok " });
  assert.equal(redact("[ tok ]", both), `[${REDACTED}]`);
  // the runner's summary path: a reason with the token is clean once redacted
  const md = redact(renderSummary([{ id: "e2e-call", title: "c", kind: "best-effort", status: "skipped", reason: "401 for ghs_SeCrEt123", ms: 1 }]), secrets);
  assert.ok(!md.includes("ghs_SeCrEt123"));
  assert.ok(md.includes(`401 for ${REDACTED}`));
});

// ---------- e2e skip marker ----------

test("skip(h, reason): writes the reason to the run dir's skip file and throws", () => {
  assert.equal(LIB_SKIP_FILE, SKIP_FILE);
  assert.equal(SKIP_FILE, "e2e-skip.txt");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-e2e-skip-"));
  try {
    const h = { paths: { run: path.join(dir, "run-1") } };
    const orig = console.log;
    console.log = () => {};
    try {
      assert.throws(() => skip(h, "A: rtc-node\n  not running   after 1 s"), /^Error: skipped: A: rtc-node not running after 1 s$/);
      assert.throws(() => skip(h, "   "), /skipped: no reason given/);
    } finally {
      console.log = orig;
    }
    assert.equal(fs.readFileSync(path.join(h.paths.run, SKIP_FILE), "utf8"), "no reason given\n");
    // the runner then classifies it as a skip
    const reason = fs.readFileSync(path.join(h.paths.run, SKIP_FILE), "utf8").trim();
    assert.deepEqual(classify({ kind: "best-effort", code: 1, skipReason: reason }), { status: "skipped", reason });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- artifact scrub (scripts/scrub.mjs, moved out of ci-e2e.mjs by TASK-100) ----------

test("scrubDir: every secret in every file under the dir replaced, other files untouched, each change logged", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-e2e-scrub-"));
  try {
    const run = path.join(dir, "run");
    fs.mkdirSync(path.join(run, "node", "logs"), { recursive: true });
    const files = {
      "a.log": "Bearer ghs_SeCrEt123 then ghs_SeCrEt123\n",
      "node/logs/b.txt": "reg_tok_9 and syt_bot ghs_SeCrEt123",
      "clean.json": '{"ok":true}',
      "bin.dat": Buffer.from([0, 1, 2, ...Buffer.from("syt_bot"), 255]),
    };
    for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(run, f), c);
    const before = fs.statSync(path.join(run, "clean.json")).mtimeMs;
    const logs = [];
    scrubDir(run, ["ghs_SeCrEt123", "reg_tok_9", "syt_bot", ""], (m) => logs.push(m), dir);
    assert.equal(fs.readFileSync(path.join(run, "a.log"), "utf8"), `Bearer ${REDACTED} then ${REDACTED}\n`);
    assert.equal(fs.readFileSync(path.join(run, "node/logs/b.txt"), "utf8"), `${REDACTED} and ${REDACTED} ${REDACTED}`);
    assert.equal(fs.readFileSync(path.join(run, "clean.json"), "utf8"), '{"ok":true}');
    assert.equal(fs.statSync(path.join(run, "clean.json")).mtimeMs, before, "a clean file is not rewritten");
    assert.deepEqual([...fs.readFileSync(path.join(run, "bin.dat"))], [0, 1, 2, ...Buffer.from(REDACTED), 255], "bytes around a secret kept");
    assert.deepEqual(logs.sort(), ["redacted a secret in run/a.log", "redacted a secret in run/bin.dat", "redacted a secret in run/node/logs/b.txt"]);
    for (const m of logs) for (const sec of ["ghs_SeCrEt123", "reg_tok_9", "syt_bot"]) assert.ok(!m.includes(sec), "the log names files, never secrets");
    // longest first matters: a secret that contains another is still replaced whole
    fs.writeFileSync(path.join(run, "c.log"), "[ tok ]");
    scrubDir(run, secretsFrom({ RADICA_GITHUB_TOKEN: " tok " }), () => {}, dir);
    assert.equal(fs.readFileSync(path.join(run, "c.log"), "utf8"), `[${REDACTED}]`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scrubDir: no secrets, no dir or a missing dir → nothing happens", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-e2e-scrub-"));
  try {
    fs.writeFileSync(path.join(dir, "a.log"), "ghs_x");
    const logs = [];
    scrubDir(dir, [], (m) => logs.push(m));
    scrubDir(dir, undefined, (m) => logs.push(m));
    scrubDir(dir, ["", null], (m) => logs.push(m));
    scrubDir(null, ["ghs_x"], (m) => logs.push(m));
    scrubDir(path.join(dir, "missing"), ["ghs_x"], (m) => logs.push(m));
    assert.deepEqual(logs, []);
    assert.equal(fs.readFileSync(path.join(dir, "a.log"), "utf8"), "ghs_x");
    // the default log is silent
    scrubDir(dir, ["ghs_x"]);
    assert.equal(fs.readFileSync(path.join(dir, "a.log"), "utf8"), REDACTED);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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
} from "../scripts/ci-e2e-lib.mjs";
import { SKIP_FILE as LIB_SKIP_FILE, skip } from "../testnet/e2e/lib.mjs";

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
    "e2e-two-users",
    "e2e-close-b",
    "e2e-call",
    "e2e-fedlink",
    "no-testnet-after",
  ]);
  assert.equal(new Set(IDS).size, IDS.length);
  for (const s of STEPS) {
    assert.ok(s.kind === "required" || s.kind === "best-effort", s.id);
    assert.ok(s.timeoutMin > 0 && s.timeoutMin <= 30, s.id);
    for (const n of s.needs) assert.ok(IDS.indexOf(n) < IDS.indexOf(s.id), `${s.id} needs ${n}, which runs later`);
  }
  // only the call and the fediverse step (TASK-098) are best-effort
  assert.deepEqual(STEPS.filter((s) => s.kind === "best-effort").map((s) => s.id), ["e2e-call", "e2e-fedlink"]);
  assert.equal(STEPS.find((s) => s.id === "tools").cmd, null);
  assert.equal(GRACE_MS, 60_000);
  assert.equal(CI_DIR, ".testnet-harness/ci");
});

test("STEPS: harness steps run the headless harness on existing e2e scripts, the first one fresh", () => {
  const harness = STEPS.filter((s) => s.harness);
  assert.deepEqual(harness.map((s) => s.id), ["e2e-signin", "e2e-two-users", "e2e-close-b", "e2e-call", "e2e-fedlink"]);
  for (const s of harness) {
    assert.deepEqual(s.cmd.slice(0, 3), ["node", "ui/scripts/testnet-headless.mjs", "run"]);
    assert.equal(s.cmd.at(-1), s.script);
    assert.ok(fs.existsSync(path.join(ROOT, s.script)), `${s.script} exists`);
    for (const n of ["build", "tools", "desktop-build"]) assert.ok(s.needs.includes(n), `${s.id} needs ${n}`);
  }
  assert.ok(harness[0].cmd.includes("--fresh"));
  for (const s of harness.slice(1)) {
    assert.ok(!s.cmd.includes("--fresh"), `${s.id} reuses the testnet`);
    // e2e-fedlink (TASK-098) runs A alone, with the testnet fediverse
    if (s.id !== "e2e-fedlink") assert.ok(s.cmd.includes("--b"), `${s.id} starts B`);
  }
  const fed = STEPS.find((s) => s.id === "e2e-fedlink");
  assert.deepEqual(fed.cmd, ["node", "ui/scripts/testnet-headless.mjs", "run", "--fedlink", "--script", "ui/testnet/e2e/fedlink.mjs"]);
  assert.ok(!fed.cmd.includes("--b"));
  assert.deepEqual(fed.tools, ["fedlink-bridge", "gotosocial"]);
  assert.ok(IDS.indexOf("e2e-fedlink") === IDS.indexOf("no-testnet-after") - 1, "right before no-testnet-after");
  assert.equal(STEPS.find((s) => s.id === "e2e-call").script, "ui/testnet/e2e/call.mjs");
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

test("planSteps: RADICA_E2E_CALL_REQUIRED=1 (only exactly \"1\") makes the call required", () => {
  const kind = (env) => planSteps(STEPS, { env }).find((s) => s.id === "e2e-call").kind;
  assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "1" }), "required");
  assert.equal(kind({}), "best-effort");
  assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "0" }), "best-effort");
  assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "" }), "best-effort");
  assert.equal(kind({ RADICA_E2E_CALL_REQUIRED: "true" }), "best-effort");
  // nothing else changes kind: the fediverse step stays best-effort
  const req = planSteps(STEPS, { env: { RADICA_E2E_CALL_REQUIRED: "1" } });
  assert.deepEqual(req.filter((s) => s.kind !== "required").map((s) => s.id), ["e2e-fedlink"]);
});

test("missingStepTools / planSteps hasTool: e2e-fedlink skipped outside the e2e-fedlink shell (TASK-098)", () => {
  const fed = STEPS.find((s) => s.id === "e2e-fedlink");
  const why = "fedlink-bridge/gotosocial not in this shell (RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e, or nix develop .#e2e-fedlink)";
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
  // the default hasTool leaves every preset null (as before TASK-098)
  assert.ok(planSteps(STEPS).every((s) => s.preset === null));
  // off Linux the platform reason wins over the tools
  assert.deepEqual(planSteps(STEPS, { platform: "darwin", hasTool: () => false }).find((s) => s.id === "e2e-fedlink").preset, { status: "skipped", reason: "harness is Linux only" });
  // a required step with missing tools would fail, not skip
  const req = planSteps([{ ...fed, kind: "required" }], { hasTool: () => false });
  assert.deepEqual(req[0].preset, { status: "failed", reason: why });
  // the CI job's selection
  assert.deepEqual(planSteps(STEPS, { only: ["tools", "build", "desktop-build", "e2e-fedlink"] }).map((s) => s.id), ["tools", "build", "desktop-build", "e2e-fedlink"]);
  assert.match(CI_USAGE, /RADICA_E2E_SHELL=e2e-fedlink/);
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

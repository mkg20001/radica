// Pure helpers of the CI end-to-end sequence (TASK-097: scripts/ci-e2e.mjs, `npm run ci:e2e`, `nix run .#ci-e2e`,
// .github/workflows/e2e.yml). No I/O, no spawning: the step table, the arguments, which steps run, the tool version
// check against the pin, how a finished step is classified and the summary, so `ui/tests/ciE2e.test.ts` checks them
// without a node, a display or cargo.

/** The Freenet tools pin (checkout-relative): read by the flake (`packages.freenet-bin`/`fdev-bin`) and the `tools` step. */
export const PIN_FILE = "ui/testnet/freenet-tools.json";
/** Where the runner writes its logs, node log copies and the summary (checkout-relative; wiped at every start). */
export const CI_DIR = ".testnet-harness/ci";
/** The file an e2e script writes into its run dir when it skips itself (`skip(h, reason)` in ui/testnet/e2e/lib.mjs). */
export const SKIP_FILE = "e2e-skip.txt";
/** After a timeout or an interrupt: SIGTERM to the step's process group, this long for the harness to tear down, then SIGKILL. */
export const GRACE_MS = 60_000;

const HEADLESS = ["node", "ui/scripts/testnet-headless.mjs", "run"];
/** Harness steps other than e2e-fedlink (TASK-102): fedlink is on by default, these runs keep it off (deterministic, nothing
 *  started beyond the testnet, no fedlink tools needed in the e2e shell). */
const HEADLESS_NO_FEDLINK = [...HEADLESS, "--no-fedlink"];

/** The sequence, in order. `cmd`: argv ("node" = the runner's own node; null for `tools`, which the runner checks itself);
 *  `timeoutMin`: per step; `kind`: "required" (a failure fails the run) or "best-effort" (reported, never fails it);
 *  `needs`: steps that must have passed (when they are part of the run) for this one to run; `harness`: a run of the
 *  headless harness (run dir, node log copy, Linux only); `script`: the e2e script it runs; `env`: variables added to the
 *  step's environment (`stepEnv`); `testnet`: uses the harness testnet without the harness (node kill after the grace,
 *  node log copy); `runs`: where its run dirs appear (checkout-relative: recorded in the summary, skip file read,
 *  scrubbed). `harness: true` implies both, with the harness's own runs dir. `tools`: programs it needs on PATH beyond
 *  the e2e shell's (missing: skipped, see `planSteps`). */
export const STEPS = [
  { id: "tools", title: "Pinned freenet and fdev", cmd: null, timeoutMin: 1, kind: "required", needs: [] },
  { id: "unit", title: "UI unit tests", cmd: ["npm", "run", "test:ui"], timeoutMin: 10, kind: "required", needs: [] },
  { id: "build", title: "UI production build", cmd: ["npm", "run", "build:ui"], timeoutMin: 10, kind: "required", needs: [] },
  {
    id: "no-testnet",
    title: "No testnet settings in ui/dist",
    cmd: ["node", "ui/scripts/check-no-testnet.mjs", "ui/dist"],
    timeoutMin: 2,
    kind: "required",
    needs: ["build"],
  },
  {
    id: "desktop-test",
    title: "Desktop app tests",
    // build.rs embeds ui/dist
    cmd: ["cargo", "test", "--locked", "--manifest-path", "apps/Cargo.toml", "-p", "radica-desktop"],
    timeoutMin: 30,
    kind: "required",
    needs: ["build"],
  },
  {
    id: "desktop-build",
    title: "Desktop app debug build",
    // the debug build the harness's `cargo run` reuses
    cmd: ["cargo", "build", "--locked", "--manifest-path", "apps/Cargo.toml", "-p", "radica-desktop", "--bins"],
    timeoutMin: 30,
    kind: "required",
    needs: ["build"],
  },
  {
    id: "e2e-signin",
    title: "E2E: sign in as Alice (fresh testnet)",
    cmd: [...HEADLESS_NO_FEDLINK, "--fresh", "--script", "ui/testnet/e2e/signin-alice.mjs"],
    script: "ui/testnet/e2e/signin-alice.mjs",
    timeoutMin: 15,
    kind: "required",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-114: A launched with e2e-signin's stored session signs out, and stays signed out across in-app reloads
    id: "e2e-signout",
    title: "E2E: Sign Out sticks across in-app reloads",
    cmd: [...HEADLESS_NO_FEDLINK, "--script", "ui/testnet/e2e/signout-reload.mjs"],
    script: "ui/testnet/e2e/signout-reload.mjs",
    timeoutMin: 15,
    kind: "required",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    id: "e2e-two-users",
    title: "E2E: two users (follow, DM)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/two-users.mjs"],
    script: "ui/testnet/e2e/two-users.mjs",
    timeoutMin: 15,
    kind: "required",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    id: "e2e-close-b",
    title: "E2E: closing B",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/close-b.mjs"],
    script: "ui/testnet/e2e/close-b.mjs",
    timeoutMin: 10,
    kind: "required",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-102: A alone on a testnet without a fedlink bridge: Identity → Fediverse says the testnet has no bridge
    // (TESTNET_NO_BRIDGE_TEXT), never the production bridge's domain
    id: "e2e-fedi-nobridge",
    title: "E2E: testnet without a fediverse bridge",
    cmd: [...HEADLESS_NO_FEDLINK, "--script", "ui/testnet/e2e/fedi-nobridge.mjs"],
    script: "ui/testnet/e2e/fedi-nobridge.mjs",
    timeoutMin: 10,
    kind: "required",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-115: B as Dave (nobody wrote to him, calls off): Alice's first DM creates his inbox and must show live
    id: "e2e-dm-first-contact",
    title: "E2E: first DM to someone nobody wrote to arrives live",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/dm-first-contact.mjs"],
    script: "ui/testnet/e2e/dm-first-contact.mjs",
    timeoutMin: 10,
    kind: "required",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    id: "e2e-call",
    title: "E2E: call A to B (libp2p, rtc-node)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/call.mjs"],
    script: "ui/testnet/e2e/call.mjs",
    timeoutMin: 12,
    // networked (rtc-node from the nightly release): RADICA_E2E_CALL_REQUIRED=1 makes it required
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-095 test-6: both ↔ both (libp2p), WebRTC-only ↔ both (WebRTC both ways), the libp2p enable prompt, Debug
    // mode's PeerIds; the Rust WebRTC and native libp2p engines need the debug build's fake audio device on the harness
    id: "e2e-call-matrix",
    title: "E2E: call matrix (WebRTC and libp2p side by side)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/call-matrix.mjs"],
    script: "ui/testnet/e2e/call-matrix.mjs",
    env: { RADICA_CALL_FAKE_AUDIO: "1" },
    timeoutMin: 25,
    // networked like e2e-call (rtc-node from the nightly release); RADICA_E2E_CALL_REQUIRED=1 makes it required too
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-096 test-5: a libp2p video call A ↔ B, window video (VP8 in each call window, WebKit's mock camera) beside the
    // native engine's audio (the debug build's fake audio device): frames decoded both ways, unblur, camera off, hang up
    id: "e2e-call-video",
    title: "E2E: libp2p video call (window video)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/call-video.mjs"],
    script: "ui/testnet/e2e/call-video.mjs",
    env: { RADICA_CALL_FAKE_AUDIO: "1" },
    timeoutMin: 20,
    // networked like e2e-call (rtc-node from the nightly release); RADICA_E2E_CALL_REQUIRED=1 makes it required too
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-106 test-5: device choice: Settings' device setup window (mock cameras, the fake native microphones and
    // speakers), a libp2p video call with the chosen devices, switching camera and microphone mid-call, a device that is
    // gone falling back to the default with the notice, hang up; the native engine needs the debug build's fake audio
    id: "e2e-call-devices",
    title: "E2E: call device choice (setup, switch, fallback)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/call-devices.mjs"],
    script: "ui/testnet/e2e/call-devices.mjs",
    env: { RADICA_CALL_FAKE_AUDIO: "1" },
    timeoutMin: 20,
    // networked like e2e-call (rtc-node from the nightly release); RADICA_E2E_CALL_REQUIRED=1 makes it required too
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-103 test-4: Window release: 10× A hangs up, 3× B hangs up, 2× B declines a libp2p video call; both call
    // windows closed ≤ 2 s and both sides' rtc-node sessions/channels back ≤ 5 s each round (native audio: fake device)
    id: "e2e-call-hangup",
    title: "E2E: call hang-up releases rtc-node sessions (15 rounds)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/call-hangup.mjs"],
    script: "ui/testnet/e2e/call-hangup.mjs",
    env: { RADICA_CALL_FAKE_AUDIO: "1" },
    timeoutMin: 25,
    // networked like e2e-call (rtc-node from the nightly release); RADICA_E2E_CALL_REQUIRED=1 makes it required too
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    // TASK-113 test-4: B switches to Carol, who never wrote to Alice: A's call warns first ("Call anyway" / "Cancel"),
    // calling anyway never rings and the ring timeout says why; after Carol writes, she rings and Accept connects both.
    // Reuses the testnet like the other call steps; a later step's signInViaMock switches B back to Bob
    id: "e2e-call-first-contact",
    title: "E2E: call to someone who never wrote (warning, no ring, then rings)",
    cmd: [...HEADLESS_NO_FEDLINK, "--b", "--script", "ui/testnet/e2e/call-first-contact.mjs"],
    script: "ui/testnet/e2e/call-first-contact.mjs",
    timeoutMin: 15,
    // networked like e2e-call (rtc-node from the nightly release); RADICA_E2E_CALL_REQUIRED=1 makes it required too
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
  },
  {
    id: "e2e-matrix",
    title: "E2E: Matrix bridge with continuwuity (no display)",
    cmd: ["node", "ui/scripts/matrix-bridge-e2e.mjs"],
    script: "ui/scripts/matrix-bridge-e2e.mjs",
    timeoutMin: 15,
    // TASK-100: nothing networked at run time (continuwuity from the Nix store, federation off, the local testnet)
    kind: "required",
    needs: ["build", "tools"],
    testnet: true,
    runs: ".testnet-harness/matrix/runs",
  },
  {
    // TASK-105: the testnet fediverse (fedlink bridge + GoToSocial on harness port + 201..203). Only the e2e-fedlink shell
    // has the tools (RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e); elsewhere it is skipped. No --fresh: the harness
    // testnet of the steps before is reused (the runner rebuilds Radica with the local bridge either way). No fedlink
    // flag (TASK-102): it proves the default. --drop-storage radica_fedlink_ (TASK-112): A launches without a fedlink cache
    // or claim marker in its storage file, so the script's clean reload proves the bridge starts from the durable marker.
    id: "e2e-fedlink",
    title: "E2E: follow a GoToSocial account through fedlink",
    cmd: [...HEADLESS, "--drop-storage", "radica_fedlink_", "--script", "ui/testnet/e2e/fedlink.mjs"],
    script: "ui/testnet/e2e/fedlink.mjs",
    timeoutMin: 25,
    kind: "best-effort",
    needs: ["build", "tools", "desktop-build"],
    harness: true,
    tools: ["fedlink-bridge", "gotosocial"],
  },
  {
    id: "no-testnet-after",
    title: "No testnet settings in ui/dist (with the harness testnet's keys)",
    cmd: ["node", "ui/scripts/check-no-testnet.mjs", "ui/dist"],
    timeoutMin: 2,
    kind: "required",
    needs: ["build"],
  },
];

export const CI_USAGE = `Usage: node ui/scripts/ci-e2e.mjs [--only id,…] [--skip id,…] [--list]
  (also: npm run ci:e2e -- …, nix run .#ci-e2e -- …)
Runs the CI end-to-end sequence: pinned tools, UI unit tests and build, check-no-testnet, desktop tests and build, the
headless harness e2e scripts on a fresh testnet (.testnet-harness/; --no-fedlink except e2e-fedlink, which runs the
default with the testnet fediverse), the Matrix bridge e2e against a throwaway
continuwuity on the same testnet (no display), check-no-testnet again. Same as the GitHub workflow.
  --only id,…  run only these steps (their needs outside the selection count as done)
  --skip id,…  leave these steps out
  --list       print the plan and exit
Steps: ${STEPS.map((s) => s.id).join(", ")}
Env: RADICA_HARNESS_PORT (harness port), RADICA_E2E_CALL_REQUIRED=1 (the call steps fail the run), RADICA_E2E_* (scripts),
     RADICA_E2E_SHELL=e2e-fedlink (nix run .#ci-e2e: the shell with fedlink-bridge and gotosocial for e2e-fedlink).
Output: ${CI_DIR}/<step>.log, ${CI_DIR}/<step>/node/ (node logs), ${CI_DIR}/summary.{json,md}; runs in .testnet-harness/runs/
and .testnet-harness/matrix/runs/.
Exit: 0 every required step passed, 1 a required step failed or did not run, 2 bad arguments, 130/143 interrupted.`;

/** CLI arguments → `{ only: string[] | null, skip: string[], list, help }`. `--only`/`--skip` take a comma list (also
 *  `--only=a,b`, repeatable). Throws on an unknown flag, a missing value or an unknown step id. */
export function parseCiArgs(argv, ids = STEPS.map((s) => s.id)) {
  const o = { only: null, skip: [], list: false, help: false };
  const args = [...argv];
  const idList = (flag, raw) => {
    if (raw === undefined || raw === "" || raw.startsWith("--")) throw new Error(`${flag} needs a comma-separated list of steps\n${CI_USAGE}`);
    const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (!list.length) throw new Error(`${flag} needs a comma-separated list of steps\n${CI_USAGE}`);
    const bad = list.filter((id) => !ids.includes(id));
    if (bad.length) throw new Error(`unknown step${bad.length > 1 ? "s" : ""} ${bad.join(", ")} (steps: ${ids.join(", ")})`);
    return list;
  };
  while (args.length) {
    let a = args.shift();
    let value;
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    if (eq > 0) {
      value = a.slice(eq + 1);
      a = a.slice(0, eq);
      if (a !== "--only" && a !== "--skip") throw new Error(`unknown option ${a}=…\n${CI_USAGE}`);
    }
    if (a === "--only") o.only = [...(o.only ?? []), ...idList(a, eq > 0 ? value : args.shift())];
    else if (a === "--skip") o.skip = [...o.skip, ...idList(a, eq > 0 ? value : args.shift())];
    else if (a === "--list") o.list = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown option ${a}\n${CI_USAGE}`);
  }
  return o;
}

/** Why the harness cannot run on `platform` (`process.platform`), or null on Linux. */
const harnessPlatformError = (platform) => (platform === "linux" ? null : "harness is Linux only");

/** Why a step with `tools` cannot run in this shell (some not on PATH per `hasTool`), or null. */
export function missingStepTools(step, hasTool = () => true) {
  const missing = (step.tools ?? []).filter((t) => !hasTool(t));
  return missing.length
    ? `${missing.join("/")} not in this shell (RADICA_E2E_SHELL=e2e-fedlink nix run .#ci-e2e, or nix develop .#e2e-fedlink / nix develop .#testnet)`
    : null;
}

/** The steps of this run, in order: `[{ ...step, kind, preset }]`. `preset`: null (run it) or `{ status, reason }`
 *  decided before anything runs (a harness step off Linux: skipped locally, failed with `ci`; a step whose `tools` are not
 *  on PATH (`hasTool(name)` false): skipped, it is best-effort). `only`/`skip` drop steps (dropped steps are not in the plan
 *  and not in the summary). `env.RADICA_E2E_CALL_REQUIRED === "1"` turns the call steps (`e2e-call`, `e2e-call-matrix`,
 *  `e2e-call-video`, `e2e-call-devices`, `e2e-call-hangup`, `e2e-call-first-contact`) required. */
/** The networked call steps: best-effort unless `RADICA_E2E_CALL_REQUIRED=1`. */
export const CALL_STEPS = ["e2e-call", "e2e-call-matrix", "e2e-call-video", "e2e-call-devices", "e2e-call-hangup", "e2e-call-first-contact"];

/** The environment of `step`'s process: `base` (the runner's) plus the step's own `env`, which wins. */
export function stepEnv(step, base) {
  return { ...base, ...(step?.env ?? {}) };
}

export function planSteps(steps = STEPS, { only = null, skip = [], platform = "linux", ci = false, env = {}, hasTool = () => true } = {}) {
  const callRequired = env.RADICA_E2E_CALL_REQUIRED === "1";
  return steps
    .filter((s) => (only === null || only.includes(s.id)) && !skip.includes(s.id))
    .map((s) => {
      const kind = CALL_STEPS.includes(s.id) && callRequired ? "required" : s.kind;
      let preset = null;
      const pErr = s.harness ? harnessPlatformError(platform) : null;
      if (pErr) preset = ci ? { status: "failed", reason: `${pErr} (CI must run on Linux)` } : { status: "skipped", reason: pErr };
      const tErr = pErr ? null : missingStepTools(s, hasTool);
      if (tErr) preset = kind === "best-effort" ? { status: "skipped", reason: tErr } : { status: "failed", reason: tErr };
      return { ...s, needs: [...s.needs], kind, preset };
    });
}

/** The need of `step` that keeps it from running, given the results so far (`[{ id, status }]`) and the plan's ids:
 *  `{ status: "not run", reason }`, or null. A need outside the plan counts as done; one in the plan must have passed. */
export function blockedBy(step, results, planIds) {
  for (const need of step.needs) {
    if (!planIds.includes(need)) continue;
    const r = results.find((x) => x.id === need);
    if (!r) return { status: "not run", reason: `${need} has not run` };
    if (r.status !== "passed") return { status: "not run", reason: `${need} ${r.status === "skipped" ? "was skipped" : "failed"}` };
  }
  return null;
}

/** The version a tool's `--version` output names, or null. freenet: "Freenet version: 0.2.177 (725d894a545d)";
 *  fdev: "Freenet Development Tool 0.3.339". */
export function parseToolVersion(tool, stdout) {
  const re = tool === "freenet" ? /Freenet version:\s*v?([0-9][0-9A-Za-z.+-]*)/ : tool === "fdev" ? /Freenet Development Tool\s+v?([0-9][0-9A-Za-z.+-]*)/ : null;
  if (!re) throw new Error(`parseToolVersion: unknown tool ${tool}`);
  const m = re.exec(String(stdout ?? ""));
  return m ? m[1] : null;
}

/** `outputs`: `{ freenet, fdev }`, each `{ code, stdout, stderr, missing }` of `<tool> --version` (or a stdout string).
 *  → `{ ok, versions: { freenet, fdev }, problems: [message] }` against the pin (`version`, `fdevVersion`). */
export function checkTools(outputs, pin) {
  const want = { freenet: pin.version, fdev: pin.fdevVersion };
  const versions = {};
  const problems = [];
  for (const tool of ["freenet", "fdev"]) {
    const raw = outputs?.[tool];
    const out = typeof raw === "string" ? { code: 0, stdout: raw } : raw ?? { missing: true };
    const hint = "run inside `nix develop .#e2e` or `nix run .#ci-e2e`";
    if (out.missing) {
      versions[tool] = null;
      problems.push(`${tool} not found (pinned in ${PIN_FILE}): ${hint}`);
      continue;
    }
    const v = parseToolVersion(tool, `${out.stdout ?? ""}\n${out.stderr ?? ""}`);
    versions[tool] = v;
    if (out.code !== 0 && out.code !== undefined) problems.push(`${tool} --version exited ${out.code} (pinned in ${PIN_FILE}): ${hint}`);
    else if (v === null) problems.push(`${tool} --version printed no version (${String(out.stdout ?? "").trim().split(/\r?\n/)[0] || "nothing"}; pinned in ${PIN_FILE}): ${hint}`);
    else if (v !== want[tool]) problems.push(`${tool} is ${v}, the pin (${PIN_FILE}) wants ${want[tool]}: ${hint}`);
  }
  return { ok: problems.length === 0, versions, problems };
}

/** The line of a step's output that best says why it failed: the last `[harness] … failed: …` line, else the last
 *  `[harness]` / `[testnet]` / `check-no-testnet:` line, else the last non-empty line; at most 200 characters; "" if none. */
export function failureLine(output) {
  const lines = String(output ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim())
    .filter(Boolean);
  const pick =
    lines.findLast((l) => /^\[harness\] .*failed:/.test(l)) ??
    lines.findLast((l) => /^(\[harness\]|\[testnet\]|check-no-testnet:)/.test(l)) ??
    lines.at(-1) ??
    "";
  return pick.length > 200 ? `${pick.slice(0, 199)}…` : pick;
}

/** A finished step → `{ status, reason }`. `code`: exit code (null when killed by `signal`); `timedOut` with
 *  `timeoutMin`; `skipReason`: the run dir's skip file (the script skipped itself); `lastLine`: `failureLine` of its
 *  output. Exit 0 → passed; timeout → failed (best-effort) / failed "timed out after N min"; a skip → skipped
 *  (best-effort) / failed "skipped: …" (required: a skip is not a pass); other nonzero → failed (best-effort) / failed. */
export function classify({ kind, code, signal = null, timedOut = false, timeoutMin = null, skipReason = null, lastLine = "" }) {
  const failed = kind === "best-effort" ? "failed (best-effort)" : "failed";
  if (timedOut) return { status: failed, reason: `timed out after ${timeoutMin ?? "?"} min` };
  if (code === 0 && !signal) return { status: "passed", reason: "" };
  if (skipReason) return kind === "best-effort" ? { status: "skipped", reason: skipReason } : { status: "failed", reason: `skipped: ${skipReason}` };
  const why = signal ? `killed by ${signal}` : `exit ${code}`;
  return { status: failed, reason: lastLine ? `${lastLine} (${why})` : why };
}

/** The run dir a harness step created: the new name in the runs listing after vs before (the latest if several), or null. */
export function newRunDir(before, after) {
  const old = new Set(before);
  const fresh = after.filter((n) => !old.has(n)).sort();
  return fresh.length ? fresh.at(-1) : null;
}

/** Environment variables whose values never reach a log, the summary or an artifact (TASK-097 core-6: CI's read-only
 *  GitHub token for the rtc-node release lookup). */
export const SECRET_ENV = ["RADICA_GITHUB_TOKEN"];
/** What a secret is replaced with. */
export const REDACTED = "***";

/** The secret values set in `env` (non-empty after trimming; the raw and the trimmed value), longest first. */
export function secretsFrom(env) {
  const out = new Set();
  for (const k of SECRET_ENV) {
    const v = env?.[k];
    if (typeof v !== "string" || !v.trim()) continue;
    out.add(v);
    out.add(v.trim());
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every occurrence of each of `secrets` replaced by `REDACTED`. */
export function redact(text, secrets) {
  let t = String(text ?? "");
  for (const s of secrets) if (s) t = t.split(s).join(REDACTED);
  return t;
}

/** "passed", "skipped: why", "failed (best-effort): why", … */
export const statusText = (r) => (r.reason ? `${r.status}: ${r.reason}` : r.status);

/** Milliseconds → "850 ms", "12.3 s", "4 min 05 s". */
export function formatMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

/** 1 if a required step failed or did not run, else 0 (best-effort failures and skips never fail the run). */
export function exitCodeOf(results) {
  return results.some((r) => r.kind === "required" && (r.status === "failed" || r.status === "not run")) ? 1 : 0;
}

const cell = (s) => String(s ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

/** The summary as markdown (the job summary and `summary.md`): a verdict line and one table row per step
 *  (`[{ id, title, kind, status, reason, ms, run }]`). */
export function renderSummary(results, { title = "E2E (ci:e2e)", interrupted = null } = {}) {
  const code = exitCodeOf(results);
  const count = (pred) => results.filter(pred).length;
  const parts = [
    `${count((r) => r.status === "passed")} passed`,
    `${count((r) => r.status === "failed")} failed`,
    `${count((r) => r.status === "failed (best-effort)")} failed (best-effort)`,
    `${count((r) => r.status === "skipped")} skipped`,
    `${count((r) => r.status === "not run")} not run`,
  ];
  const verdict = interrupted ? `interrupted (${interrupted})` : code === 0 ? "passed" : "failed";
  const rows = results.map(
    (r) =>
      `| \`${cell(r.id)}\` ${cell(r.title)}${r.kind === "best-effort" ? " _(best-effort)_" : ""} | ${cell(statusText(r))} | ${cell(formatMs(r.ms))} | ${r.run ? `\`${cell(r.run)}\`` : ""} |`
  );
  return [`## ${title}: ${verdict}`, "", `${parts.join(", ")}.`, "", "| Step | Result | Time | Run dir |", "|---|---|---|---|", ...rows, ""].join("\n");
}

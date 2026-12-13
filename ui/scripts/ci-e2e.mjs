// The CI end-to-end sequence (TASK-097): the same steps on GitHub (.github/workflows/e2e.yml) and on a laptop.
//   node ui/scripts/ci-e2e.mjs [--only id,…] [--skip id,…] [--list]
//   (npm run ci:e2e -- …, nix run .#ci-e2e -- …: the latter inside the e2e shell with the pinned freenet/fdev)
// Each step runs as its own process group with a timeout (SIGTERM, 60 s for the harness to tear down, then SIGKILL to
// the group and the harness testnet's node), output shown live and tee'd to .testnet-harness/ci/<step>.log. Harness
// steps get their run dir recorded and the node log copied. Summary: .testnet-harness/ci/summary.{json,md}, appended to
// $GITHUB_STEP_SUMMARY when set. The decisions (steps, plan, classification, summary) are in ci-e2e-lib.mjs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  CI_DIR,
  CI_USAGE,
  GRACE_MS,
  PIN_FILE,
  SKIP_FILE,
  REDACTED,
  STEPS,
  blockedBy,
  checkTools,
  classify,
  exitCodeOf,
  failureLine,
  formatMs,
  newRunDir,
  parseCiArgs,
  planSteps,
  redact,
  renderSummary,
  secretsFrom,
  statusText,
} from "./ci-e2e-lib.mjs";
import { harnessPaths } from "./harness-lib.mjs";
import { onPath } from "./harness.mjs";
import { CHECKOUT_ROOT, testnetPaths } from "./testnet-lib.mjs";

const root = CHECKOUT_ROOT;
const ciDir = path.join(root, CI_DIR);
const H = harnessPaths(root);
const T = testnetPaths(root, H.state);
const gha = process.env.GITHUB_ACTIONS === "true";
// values that never reach a log, the summary or an artifact (RADICA_GITHUB_TOKEN); the steps still get them in their env
const secrets = secretsFrom(process.env);
const clean = (t) => redact(t, secrets);
const say = (m) => console.log(`[ci-e2e] ${clean(m)}`);

let opts;
try {
  opts = parseCiArgs(process.argv.slice(2));
} catch (e) {
  console.error(`[ci-e2e] ${e.message}`);
  process.exit(2);
}
if (opts.help) {
  console.log(CI_USAGE);
  process.exit(0);
}

const plan = planSteps(STEPS, { only: opts.only, skip: opts.skip, platform: process.platform, ci: process.env.CI === "true", env: process.env, hasTool: (t) => onPath(t) });
const planIds = plan.map((s) => s.id);

if (opts.list) {
  for (const s of plan)
    console.log(
      `${s.id.padEnd(17)} ${s.kind.padEnd(11)} ${String(s.timeoutMin).padStart(3)} min  ${s.preset ? `[${statusText(s.preset)}] ` : ""}${s.cmd ? s.cmd.join(" ") : `freenet --version, fdev --version (= ${PIN_FILE})`}${s.needs.length ? `   needs: ${s.needs.join(", ")}` : ""}`
    );
  process.exit(0);
}

// ---- state shared with the signal handlers ----
const results = [];
let current = null; // { child, step, kill(signal) }
let interrupted = null;


function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {}
}

/** SIGKILL the harness testnet's node (its own process group, so the step's group kill misses it), if it is ours. */
function killHarnessNode() {
  let pid;
  try {
    pid = Number(fs.readFileSync(T.nodePid, "utf8").trim());
  } catch {
    return;
  }
  if (!Number.isInteger(pid) || pid <= 1) return;
  let cmdline = "";
  try {
    cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
  } catch {
    return; // gone (or not Linux)
  }
  // only the harness testnet's freenet (a stale pid file must not take down an unrelated process)
  if (!/freenet/.test(cmdline) || !cmdline.includes(H.state)) return;
  say(`killing the harness testnet node (pid ${pid})`);
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
}

/** Run `cmd` as its own process group; output live + tee'd to `logFile`. → `{ code, signal, timedOut, output }`
 *  (`output`: the last 64 KiB). */
function runStep(step, cmd, logFile) {
  return new Promise((resolve) => {
    const log = fs.createWriteStream(logFile, { flags: "a" });
    let tail = "";
    const keep = (text) => {
      tail = (tail + text).slice(-65536);
    };
    // with a secret set, output goes out line by line, redacted (a value split across chunks is still caught)
    const tee = (out) => {
      let pending = "";
      const emit = (text) => {
        out.write(text);
        log.write(text);
        keep(text);
      };
      return {
        write(buf) {
          if (!secrets.length) return emit(buf.toString("utf8"));
          pending += buf.toString("utf8");
          const cut = pending.lastIndexOf("\n") + 1;
          if (cut > 0) {
            emit(clean(pending.slice(0, cut)));
            pending = pending.slice(cut);
          }
        },
        flush() {
          if (pending) emit(clean(pending));
          pending = "";
        },
      };
    };
    const outTee = tee(process.stdout);
    const errTee = tee(process.stderr);
    const exe = cmd[0] === "node" ? process.execPath : cmd[0];
    let child;
    try {
      child = spawn(exe, cmd.slice(1), { cwd: root, env: process.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      log.end(`[ci-e2e] cannot start ${cmd[0]}: ${e.message}\n`);
      return resolve({ code: 127, signal: null, timedOut: false, output: `cannot start ${cmd[0]}: ${e.message}` });
    }
    let timedOut = false;
    let graceTimer = null;
    const terminate = (why) => {
      if (graceTimer) return;
      say(`${step.id}: ${why}: SIGTERM to the step, ${GRACE_MS / 1000} s to tear down`);
      killGroup(child.pid, "SIGTERM");
      graceTimer = setTimeout(() => {
        say(`${step.id}: still running after ${GRACE_MS / 1000} s: SIGKILL`);
        killGroup(child.pid, "SIGKILL");
        if (step.harness) killHarnessNode();
      }, GRACE_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate(`timed out after ${step.timeoutMin} min`);
    }, step.timeoutMin * 60_000);
    current = { step, terminate };
    child.stdout.on("data", (b) => outTee.write(b));
    child.stderr.on("data", (b) => errTee.write(b));
    child.on("error", (e) => {
      const msg = `cannot start ${cmd[0]}: ${e.message}${e.code === "ENOENT" ? " (not on PATH: run inside `nix develop .#e2e`)" : ""}`;
      errTee.write(Buffer.from(`[ci-e2e] ${msg}\n`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(graceTimer);
      // whatever the step left in its group (a harness that died hard) goes too
      killGroup(child.pid, "SIGKILL");
      current = null;
      outTee.flush();
      errTee.flush();
      log.end(() => resolve({ code: code ?? (signal ? null : 1), signal, timedOut, output: tail }));
    });
  });
}

function capture(cmd, args) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(cmd, args, { cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
    } catch (e) {
      return resolve({ code: 127, stdout: "", stderr: e.message, missing: e.code === "ENOENT" });
    }
    child.stdout.on("data", (b) => (stdout += b));
    child.stderr.on("data", (b) => (stderr += b));
    child.on("error", (e) => resolve({ code: 127, stdout, stderr: e.message, missing: e.code === "ENOENT" }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function toolsStep(step, logFile) {
  let pin;
  try {
    pin = JSON.parse(fs.readFileSync(path.join(root, PIN_FILE), "utf8"));
  } catch (e) {
    fs.writeFileSync(logFile, `cannot read ${PIN_FILE}: ${e.message}\n`);
    return { status: "failed", reason: `cannot read ${PIN_FILE}: ${e.message}` };
  }
  const outputs = {};
  let text = "";
  for (const tool of ["freenet", "fdev"]) {
    outputs[tool] = await capture(tool, ["--version"]);
    text += `$ ${tool} --version (exit ${outputs[tool].code})\n${outputs[tool].stdout}${outputs[tool].stderr}\n`;
  }
  const r = checkTools(outputs, pin);
  text += r.ok ? `ok: freenet ${r.versions.freenet}, fdev ${r.versions.fdev} (${PIN_FILE})\n` : `${r.problems.join("\n")}\n`;
  text = clean(text);
  process.stdout.write(text);
  fs.writeFileSync(logFile, text);
  return r.ok ? { status: "passed", reason: "" } : { status: step.kind === "best-effort" ? "failed (best-effort)" : "failed", reason: r.problems.join("; ") };
}

const listRuns = () => {
  try {
    return fs.readdirSync(H.runs);
  } catch {
    return [];
  }
};

/** The harness testnet's node log (freenet.out, logs/) → `<ci>/<id>/node/`; it lives in the state dir, which the next
 *  `--fresh` wipes. */
function copyNodeLogs(id) {
  const dest = path.join(ciDir, id, "node");
  for (const src of [T.nodeOut, T.nodeLogs]) {
    if (!fs.existsSync(src)) continue;
    try {
      fs.mkdirSync(dest, { recursive: true });
      fs.cpSync(src, path.join(dest, path.basename(src)), { recursive: true });
    } catch (e) {
      say(`${id}: could not copy ${path.relative(root, src)}: ${e.message}`);
    }
  }
}

/** Replace any secret in the files under `dir` (the harness run dir, the node log copies): they become the artifact.
 *  Files over 64 MiB are left alone (no secret is expected anywhere; this is the safety net). */
function scrubDir(dir) {
  if (!secrets.length || !dir || !fs.existsSync(dir)) return;
  const needles = secrets.map((x) => Buffer.from(x, "utf8"));
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        try {
          if (fs.statSync(p).size > 64 * 1024 * 1024) continue;
          const b = fs.readFileSync(p);
          if (!needles.some((n) => b.includes(n))) continue;
          let out = b;
          for (const n of needles) {
            const parts = [];
            let at = 0;
            for (let i = out.indexOf(n); i !== -1; i = out.indexOf(n, at)) {
              parts.push(out.subarray(at, i), Buffer.from(REDACTED));
              at = i + n.length;
            }
            parts.push(out.subarray(at));
            out = Buffer.concat(parts);
          }
          fs.writeFileSync(p, out);
          say(`redacted a secret in ${path.relative(root, p)}`);
        } catch (err) {
          say(`cannot scrub ${path.relative(root, p)}: ${err.message}`);
        }
      }
    }
  };
  walk(dir);
}

function writeSummary() {
  const md = renderSummary(results, { interrupted });
  try {
    fs.mkdirSync(ciDir, { recursive: true });
    fs.writeFileSync(path.join(ciDir, "summary.json"), JSON.stringify(results, null, 2) + "\n");
    fs.writeFileSync(path.join(ciDir, "summary.md"), md);
  } catch (e) {
    say(`cannot write the summary: ${e.message}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
    } catch (e) {
      say(`cannot append to GITHUB_STEP_SUMMARY: ${e.message}`);
    }
  }
  console.log(`\n${md}`);
  say(`summary: ${path.relative(root, path.join(ciDir, "summary.md"))}`);
}

function record(step, r, ms = null, run = null) {
  const entry = { id: step.id, title: step.title, kind: step.kind, status: r.status, reason: clean(r.reason ?? ""), ms, run };
  results.push(entry);
  const line = `${step.id}: ${statusText(entry)}${ms !== null ? ` (${formatMs(ms)})` : ""}`;
  say(line);
  if (gha && entry.status === "failed") console.log(`::error title=ci:e2e ${step.id}::${statusText(entry)}`);
  else if (gha && entry.status === "not run" && step.kind === "required") console.log(`::error title=ci:e2e ${step.id}::${statusText(entry)}`);
  else if (gha && (entry.status === "failed (best-effort)" || entry.status === "skipped")) console.log(`::warning title=ci:e2e ${step.id}::${statusText(entry)}`);
}

function onSignal(sig) {
  if (interrupted) return;
  interrupted = sig;
  say(`${sig}: stopping${current ? ` ${current.step.id}` : ""}`);
  if (current) current.terminate(sig);
  else finish();
}
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));

function finish() {
  scrubDir(ciDir);
  for (const s of plan) if (!results.some((r) => r.id === s.id)) record(s, { status: "not run", reason: interrupted ? `interrupted (${interrupted})` : "" });
  writeSummary();
  process.exit(interrupted === "SIGINT" ? 130 : interrupted === "SIGTERM" ? 143 : exitCodeOf(results));
}

// ---- run ----
fs.rmSync(ciDir, { recursive: true, force: true });
fs.mkdirSync(ciDir, { recursive: true });
say(`${plan.length} step${plan.length === 1 ? "" : "s"}: ${planIds.join(", ")}${process.env.RADICA_HARNESS_PORT ? ` (harness port ${process.env.RADICA_HARNESS_PORT})` : ""}`);

for (const step of plan) {
  if (interrupted) break;
  if (step.preset) {
    record(step, step.preset);
    continue;
  }
  const blocked = blockedBy(step, results, planIds);
  if (blocked) {
    record(step, blocked);
    continue;
  }
  const logFile = path.join(ciDir, `${step.id}.log`);
  if (gha) console.log(`::group::${step.id}: ${step.title}`);
  else say(`── ${step.id}: ${step.title}`);
  const t0 = Date.now();
  let r;
  let run = null;
  if (step.cmd === null) {
    r = await toolsStep(step, logFile);
  } else if (step.script && !fs.existsSync(path.join(root, step.script))) {
    const why = `${step.script} does not exist`;
    fs.writeFileSync(logFile, `${why}\n`);
    r = classify({ kind: step.kind, code: 1, skipReason: why });
  } else {
    fs.writeFileSync(logFile, `$ ${step.cmd.join(" ")}\n`);
    const before = step.harness ? listRuns() : [];
    const res = await runStep(step, step.cmd, logFile);
    let skipReason = null;
    if (step.harness) {
      const name = newRunDir(before, listRuns());
      if (name) {
        run = path.relative(root, path.join(H.runs, name));
        try {
          skipReason = fs.readFileSync(path.join(H.runs, name, SKIP_FILE), "utf8").trim() || "skipped (no reason given)";
        } catch {}
      }
      copyNodeLogs(step.id);
      if (name) scrubDir(path.join(H.runs, name));
      scrubDir(path.join(ciDir, step.id));
    }
    r = interrupted && !res.timedOut
      ? { status: step.kind === "best-effort" ? "failed (best-effort)" : "failed", reason: `interrupted (${interrupted})` }
      : classify({ kind: step.kind, code: res.code, signal: res.signal, timedOut: res.timedOut, timeoutMin: step.timeoutMin, skipReason, lastLine: failureLine(res.output) });
  }
  if (gha) console.log("::endgroup::");
  record(step, r, Date.now() - t0, run);
}
finish();

// Script test of attester/start.sh: bash with stub `freenet`, `node`, `sleep` on PATH (TASK-027).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const START = new URL("../start.sh", import.meta.url).pathname;
const REAL_SLEEP = execFileSync("bash", ["-c", "command -v sleep"]).toString().trim();
const TOKEN = "syt_secret_token_do_not_log";

/** Temp dir with stubs; the `node` stub ignores start.sh's /app paths and tells the two processes apart by argv. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "start-sh-"));
  const stub = (name, body) => { writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  stub("freenet", `exec ${REAL_SLEEP} 30`);
  stub("node", `
if [ "$1" = "src/main.js" ]; then
  echo "attester DATA_DIR=$DATA_DIR"
  [ -n "$ATTESTER_EXIT_AFTER" ] && { ${REAL_SLEEP} "$ATTESTER_EXIT_AFTER"; exit 3; }
  exec ${REAL_SLEEP} 30
fi
echo "run" >> "${dir}/bridge.runs"
echo "bridge DATA_DIR=$DATA_DIR"
echo "boom" >&2
exit 1`);
  // records the backoff; after 4 calls blocks so the loop stops growing
  stub("sleep", `echo "$1" >> "${dir}/sleeps"; [ "$(wc -l < "${dir}/sleeps")" -ge 4 ] && exec ${REAL_SLEEP} 30; exit 0`);
  return dir;
}

/** Run start.sh until `until(dir)` holds or it exits; returns { out, code }. Kills the whole process group. */
function run(dir, env, until) {
  return new Promise((resolve) => {
    const child = spawn("bash", [START], {
      cwd: dir, detached: true,
      env: { PATH: `${dir}:${process.env.PATH}`, DATA_DIR: "/data", ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    let code = null;
    const finish = () => {
      clearInterval(poll); clearTimeout(timer);
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
      setTimeout(() => { rmSync(dir, { recursive: true, force: true }); resolve({ out, code }); }, 100);
    };
    child.on("exit", (c) => { code = c; finish(); });
    const poll = setInterval(() => { if (until?.(dir, out)) finish(); }, 50);
    const timer = setTimeout(finish, 8000);
  });
}

const lines = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8").trim().split("\n") : []);

test("start.sh: MATRIX vars unset -> bridge off, never started", async () => {
  const dir = setup();
  let runs;
  const { out, code } = await run(dir, { MATRIX_HOMESERVER: "https://m.example" }, (d, o) => {
    runs = lines(d, "bridge.runs").length;
    return o.includes("matrix bridge: off") && o.includes("attester DATA_DIR");
  });
  assert.equal(code, null, "script keeps running");
  assert.match(out, /^matrix bridge: off \(MATRIX_HOMESERVER \/ MATRIX_ACCESS_TOKEN not set\)$/m);
  assert.match(out, /^attester DATA_DIR=\/data$/m);
  assert.equal(runs, 0);
  assert.doesNotMatch(out, /\[bridge\]/);
});

test("start.sh: bridge crash -> restarted alone with [bridge] prefix, growing backoff, own DATA_DIR", async () => {
  const dir = setup();
  let sleeps = [], runs = 0;
  const { out, code } = await run(dir, { MATRIX_HOMESERVER: "https://m.example", MATRIX_ACCESS_TOKEN: TOKEN }, (d) => {
    sleeps = lines(d, "sleeps"); runs = lines(d, "bridge.runs").length;
    return sleeps.length >= 4;
  });
  assert.equal(code, null, "node and attester keep running");
  assert.deepEqual(sleeps.slice(0, 4), ["5", "10", "20", "40"]);
  assert.ok(runs >= 4, `bridge restarted (${runs} runs)`);
  assert.match(out, /^\[bridge\] bridge DATA_DIR=\/data\/bridge$/m);
  assert.match(out, /^\[bridge\] boom$/m, "stderr prefixed too");
  assert.match(out, /^\[bridge\] exited with code 1, restarting in 5s$/m);
  assert.match(out, /^\[bridge\] exited with code 1, restarting in 10s$/m);
  assert.match(out, /^attester DATA_DIR=\/data$/m);
  assert.doesNotMatch(out, /matrix bridge: off/);
  assert.ok(!out.includes(TOKEN), "token never in output");
});

test("start.sh: attester exits -> script exits 1 while the bridge loop runs", async () => {
  const dir = setup();
  const { out, code } = await run(dir, { MATRIX_HOMESERVER: "https://m.example", MATRIX_ACCESS_TOKEN: TOKEN, ATTESTER_EXIT_AFTER: "0.5" });
  assert.equal(code, 1);
  assert.match(out, /^\[bridge\] /m, "bridge loop was running");
  assert.ok(!out.includes(TOKEN), "token never in output");
});

// Script test of attester/start.sh: bash with stub `freenet`, `node`, `sleep` on PATH (TASK-028).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

const START = fileURLToPath(new URL("../start.sh", import.meta.url));
const REAL_SLEEP = execFileSync("bash", ["-c", "command -v sleep"]).toString().trim();
const TOKEN = "syt_secret_token_do_not_log";

/** Temp dir with stubs; the `node` stub ignores start.sh's /app paths and tells the two processes apart by argv. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "start-sh-"));
  const stub = (name, body) => { writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  stub("freenet", `if [ "$1" = update ]; then ${REAL_SLEEP} 0.3; echo "update ran"; exit "\${UPDATE_EXIT:-0}"; fi
[ -n "$FREENET_EXIT_42" ] && { echo run >> "${dir}/node.runs"; [ "$(wc -l < "${dir}/node.runs")" -eq 1 ] && exit 42; }
[ -n "$FREENET_EXIT_AFTER" ] && { ${REAL_SLEEP} "$FREENET_EXIT_AFTER"; exit 0; }
exec ${REAL_SLEEP} 30`);
  stub("node", `
if [ "$1" = "src/main.js" ]; then
  echo "attester DATA_DIR=$DATA_DIR"
  [ -n "$ATTESTER_EXIT_AFTER" ] && { ${REAL_SLEEP} "$ATTESTER_EXIT_AFTER"; exit 3; }
  exec ${REAL_SLEEP} 30
fi
case "$*" in "--experimental-strip-types /app/archive/src/main.js")
  echo "run" >> "${dir}/archive.runs"
  echo "archive DATA_DIR=$DATA_DIR"
  exit 1 ;;
esac
case "$1" in *bridge-telegram*)
  echo "run" >> "${dir}/telegram.runs"
  echo "telegram DATA_DIR=$DATA_DIR"
  exit 1 ;;
esac
echo "run" >> "${dir}/bridge.runs"
echo "bridge DATA_DIR=$DATA_DIR"
echo "boom" >&2
[ -n "$MATRIX_STAYS" ] && exec ${REAL_SLEEP} 30
exit 1`);
  // records the backoff; after 4 calls blocks so the loop stops growing
  stub("sleep", `echo "$1" >> "${dir}/sleeps"; [ "$(wc -l < "${dir}/sleeps")" -ge 4 ] && exec ${REAL_SLEEP} 30; exit 0`);
  return dir;
}

/** Run start.sh until `until(dir)` holds or it exits; returns { out, code }. Kills the whole process group. */
function run(dir, env, until) {
  return new Promise((resolve) => {
    // Windows (Git Bash) has no POSIX process groups on the node side: record the msys pid and kill its group from bash.
    const argv = process.platform === "win32" ? ["-c", 'echo $$ > msys.pid; exec bash "$0"', START] : [START];
    const child = spawn("bash", argv, {
      cwd: dir, detached: true,
      env: { PATH: `${dir}${delimiter}${process.env.PATH}`, DATA_DIR: "/data", ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    let code = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(poll); clearTimeout(timer);
      try {
        if (process.platform === "win32") {
          execFileSync("bash", ["-c", 'kill -9 -- -"$(cat msys.pid)"'], { cwd: dir, stdio: "ignore" });
          child.stdout.destroy(); child.stderr.destroy();
        } else process.kill(-child.pid, "SIGKILL");
      } catch {}
      setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} // Windows: a dying process may still hold it
        resolve({ out, code }); }, 100);
    };
    child.on("exit", (c) => { if (!done) code = c; finish(); }); // Windows reports our own kill as 2304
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
  assert.match(out, /^services: freenet attester$/m);
  assert.match(out, /^telegram bridge: off \(TELEGRAM_BOT_TOKEN not set\)$/m);
  assert.doesNotMatch(out, /\[telegram\]/);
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
  assert.match(out, /^services: freenet attester bridge$/m);
  assert.ok(!out.includes(TOKEN), "token never in output");
});

test("start.sh: attester exits -> script exits 1 while the bridge loop runs", async () => {
  const dir = setup();
  const { out, code } = await run(dir, { MATRIX_HOMESERVER: "https://m.example", MATRIX_ACCESS_TOKEN: TOKEN, ATTESTER_EXIT_AFTER: "0.5" });
  assert.equal(code, 1);
  assert.match(out, /^\[bridge\] /m, "bridge loop was running");
  assert.ok(!out.includes(TOKEN), "token never in output");
});

// TASK-029: RADICA_SERVICES picks the services next to the node.
const MATRIX = { MATRIX_HOMESERVER: "https://m.example", MATRIX_ACCESS_TOKEN: TOKEN };

test("start.sh: RADICA_SERVICES=' Bridge ' -> bridge only, attester never started", async () => {
  const dir = setup();
  const { out, code } = await run(dir, { ...MATRIX, RADICA_SERVICES: " Bridge " }, (d) => lines(d, "sleeps").length >= 2);
  assert.equal(code, null, "script keeps running");
  assert.match(out, /^services: freenet bridge$/m);
  assert.match(out, /^\[bridge\] bridge DATA_DIR=\/data\/bridge$/m);
  assert.doesNotMatch(out, /attester DATA_DIR/);
  assert.doesNotMatch(out, /matrix bridge: off/);
  assert.ok(!out.includes(TOKEN), "token never in output");
});

test("start.sh: bridge only, node exits -> script exits 1", async () => {
  const dir = setup();
  const { out, code } = await run(dir, { ...MATRIX, RADICA_SERVICES: "bridge", FREENET_EXIT_AFTER: "0.5" });
  assert.equal(code, 1);
  assert.match(out, /^\[bridge\] /m, "bridge loop was running");
  assert.doesNotMatch(out, /attester DATA_DIR/);
});

test("start.sh: unknown service -> exit 2, error names it and the valid values, nothing started", async () => {
  const dir = setup();
  let runs = -1;
  const { out, code } = await run(dir, { ...MATRIX, RADICA_SERVICES: "attester,foo" }, (d) => { runs = lines(d, "bridge.runs").length; return false; });
  assert.equal(code, 2);
  assert.match(out, /RADICA_SERVICES: unknown service 'foo' \(valid: attester, bridge, telegram, archive\)/);
  assert.doesNotMatch(out, /attester DATA_DIR|\[bridge\]|^services:/m);
  assert.ok(runs <= 0);
  assert.ok(!out.includes(TOKEN), "token never in output");
});

test("start.sh: list with no service (',,') -> exit 2", async () => {
  const { out, code } = await run(setup(), { RADICA_SERVICES: " , ," });
  assert.equal(code, 2);
  assert.match(out, /RADICA_SERVICES: no service listed .*\(valid: attester, bridge, telegram, archive\)/);
});

test("start.sh: RADICA_SERVICES=bridge without MATRIX_ACCESS_TOKEN -> exit 2, clear error", async () => {
  const { out, code } = await run(setup(), { MATRIX_HOMESERVER: "https://m.example", RADICA_SERVICES: "bridge" });
  assert.equal(code, 2);
  assert.match(out, /^RADICA_SERVICES includes bridge but MATRIX_HOMESERVER \/ MATRIX_ACCESS_TOKEN are not set$/m);
  assert.doesNotMatch(out, /^services:|\[bridge\]|attester DATA_DIR/m);
});

test("start.sh: RADICA_SERVICES=attester with MATRIX set -> bridge never runs", async () => {
  const dir = setup();
  let runs;
  const { out, code } = await run(dir, { ...MATRIX, RADICA_SERVICES: "attester" }, (d, o) => {
    runs = lines(d, "bridge.runs").length;
    return o.includes("attester DATA_DIR");
  });
  assert.equal(code, null);
  assert.match(out, /^services: freenet attester$/m);
  assert.equal(runs, 0);
  assert.doesNotMatch(out, /\[bridge\]/);
  assert.ok(!out.includes(TOKEN), "token never in output");
});

// TASK-071: Telegram bridge in the same container.
const TG_TOKEN = "123456:tg_secret_do_not_log";

test("start.sh: TELEGRAM_BOT_TOKEN set -> opt-in, own DATA_DIR, its crash restarts only it", async () => {
  let matrixRuns, telegramRuns;
  const { out, code } = await run(setup(), { ...MATRIX, TELEGRAM_BOT_TOKEN: TG_TOKEN, MATRIX_STAYS: "1" }, (d) => {
    matrixRuns = lines(d, "bridge.runs").length;
    telegramRuns = lines(d, "telegram.runs").length;
    return telegramRuns >= 3 && matrixRuns >= 1;
  });
  assert.equal(code, null, "script keeps running");
  assert.match(out, /^services: freenet attester bridge telegram$/m);
  assert.match(out, /^\[telegram\] telegram DATA_DIR=\/data\/telegram$/m);
  assert.match(out, /^\[telegram\] exited with code 1, restarting in 5s$/m);
  assert.equal(matrixRuns, 1, "matrix bridge not restarted");
  assert.doesNotMatch(out, /\[bridge\] exited|telegram bridge: off/);
  assert.ok(!out.includes(TG_TOKEN) && !out.includes(TOKEN), "tokens never in output");
});

test("start.sh: RADICA_SERVICES=telegram -> only it, MATRIX vars ignored", async () => {
  let matrixRuns;
  const { out } = await run(setup(), { ...MATRIX, TELEGRAM_BOT_TOKEN: TG_TOKEN, RADICA_SERVICES: "telegram" }, (d) => {
    matrixRuns = lines(d, "bridge.runs").length;
    return lines(d, "telegram.runs").length >= 2;
  });
  assert.match(out, /^services: freenet telegram$/m);
  assert.equal(matrixRuns, 0);
  assert.doesNotMatch(out, /attester DATA_DIR/);
});

test("start.sh: RADICA_SERVICES=telegram without the token -> exit 2", async () => {
  const { out, code } = await run(setup(), { RADICA_SERVICES: "telegram" });
  assert.equal(code, 2);
  assert.match(out, /^RADICA_SERVICES includes telegram but TELEGRAM_BOT_TOKEN is not set$/m);
  assert.doesNotMatch(out, /^services:|\[telegram\]|attester DATA_DIR/m);
});

// TASK-120: the public archive in the same container.
test("start.sh: RADICA_SERVICES unset -> archive never runs", async () => {
  let runs;
  const { out } = await run(setup(), { ...MATRIX, TELEGRAM_BOT_TOKEN: TG_TOKEN }, (d) => {
    runs = lines(d, "archive.runs").length;
    return lines(d, "telegram.runs").length >= 2;
  });
  assert.match(out, /^services: freenet attester bridge telegram$/m);
  assert.equal(runs, 0);
  assert.doesNotMatch(out, /\[archive\]/);
});

test("start.sh: RADICA_SERVICES=archive -> only it, own DATA_DIR, restarted on crash", async () => {
  let runs, bridges;
  const { out, code } = await run(setup(), { ...MATRIX, RADICA_SERVICES: "archive" }, (d) => {
    runs = lines(d, "archive.runs").length;
    bridges = lines(d, "bridge.runs").length;
    return runs >= 2;
  });
  assert.equal(code, null, "script keeps running");
  assert.match(out, /^services: freenet archive$/m);
  assert.match(out, /^\[archive\] archive DATA_DIR=\/data\/archive$/m);
  assert.match(out, /^\[archive\] exited with code 1, restarting in 5s$/m);
  assert.equal(bridges, 0);
  assert.doesNotMatch(out, /attester DATA_DIR/);
});

// TASK-073: update at boot, so the node does not restart right after the services come up.
for (const exit of ["0", "1", "2"]) {
  test(`start.sh: boot update exit ${exit} -> runs before the services, which still start`, async () => {
    const { out, code } = await run(setup(), { UPDATE_EXIT: exit }, (_d, o) => o.includes("attester DATA_DIR"));
    assert.equal(code, null, "script keeps running");
    assert.ok(out.indexOf("update ran") >= 0 && out.indexOf("update ran") < out.indexOf("attester DATA_DIR"), out);
    assert.equal(out.includes(`freenet update: exit ${exit}, starting the installed version`), exit !== "0");
  });
}

test("start.sh: node exit 42, update exit 2 -> node restarted, script keeps running", async () => {
  let runs;
  const { out, code } = await run(setup(), { UPDATE_EXIT: "2", FREENET_EXIT_42: "1" }, (d) => (runs = lines(d, "node.runs").length) >= 2);
  assert.equal(code, null, out);
  assert.equal(runs, 2);
  assert.match(out, /freenet update detected \(exit 42\)/);
});

test("start.sh: node exit 42, update fails (exit 1) -> script exits 1", async () => {
  const { code } = await run(setup(), { UPDATE_EXIT: "1", FREENET_EXIT_42: "1" });
  assert.equal(code, 1);
});

test("start.sh: FREENET_WS on another host -> no local node, attester runs, its exit still exits 1", async () => {
  const { out, code } = await run(setup(), { FREENET_WS: "ws://srv-captain--freenet:7509/v1/contract/command", ATTESTER_EXIT_AFTER: "0.3" });
  assert.equal(code, 1, out);
  assert.match(out, /freenet node: external \(ws:\/\/srv-captain--freenet:7509/);
  assert.match(out, /services: attester\n/);
  assert.ok(!out.includes("update ran"), out);
});

for (const ws of ["ws://127.0.0.1:7509/v1/contract/command", "ws://localhost:7509/v1/contract/command", "ws://[::1]:7509/v1/contract/command"]) {
  test(`start.sh: FREENET_WS=${ws} -> local node runs`, async () => {
    const { out } = await run(setup(), { FREENET_WS: ws }, (_d, o) => o.includes("attester DATA_DIR"));
    assert.match(out, /services: freenet attester\n/);
    assert.ok(out.includes("update ran"), out);
  });
}

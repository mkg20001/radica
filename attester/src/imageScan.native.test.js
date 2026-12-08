// The real model through the real decode path: no native core for win32. Also the TASK-068 spike: prints what the
// library sends to its licence server, and time and memory per image.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadScanner } from "./imageScan.js";

test("native scanner scores a generated image", { skip: process.platform === "win32", timeout: 300_000 }, async (t) => {
  let seen = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen++;
      console.log("[licence]", req.method, req.url, JSON.stringify(req.headers), body);
      res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.DAL_LICENSE_ENDPOINT = `http://127.0.0.1:${server.address().port}/api/v1`; // before load
  const dir = await mkdtemp(join(tmpdir(), "radica-scan-"));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const { default: sharp } = await import("sharp");
  const jpeg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#3a7" } }).jpeg().toBuffer();

  let started = Date.now();
  const scan = await loadScanner(dir);
  assert.ok(scan, "the scanner did not load");
  console.log("[spike] load ms", Date.now() - started);
  for (const run of [1, 2]) {
    started = Date.now();
    const score = await scan(jpeg);
    console.log("[spike] scan", run, "ms", Date.now() - started, "score", score, "rss MB", Math.round(process.memoryUsage().rss / 1e6));
    assert.ok(score >= 0 && score <= 1, `score ${score}`);
  }
  // browsers show a JPEG that lacks its last bytes, so it must be scored, not written off as undecodable (-1)
  assert.ok((await scan(jpeg.subarray(0, -2))) >= 0, "truncated JPEG was not scored");

  for (let i = 0; i < 100 && !seen; i++) await new Promise((r) => setTimeout(r, 100));
  console.log("[spike] licence requests seen:", seen);
});

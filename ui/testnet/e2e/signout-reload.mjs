// TASK-114 test-2: in a desktop app launched with a stored session, Sign Out sticks across in-app reloads, a setting
// changed during the run survives them, and a new sign-in sticks too. Before TASK-114 every in-app reload got the
// storage as it was at launch (`native_storage_script`'s literal): Alice came straight back after Sign Out.
// Run after `e2e-signin` (A's profile holds Alice's session), without --fresh:
//   npm run app:testnet-headless -- --no-fedlink --script ui/testnet/e2e/signout-reload.mjs
// (or: nix run .#desktop-testnet-headless -- --no-fedlink --script ui/testnet/e2e/signout-reload.mjs)
// It never prints the store: only whether `radica_session` is in it and the sound setting's value.
// Leaves A signed in as Alice with the sound setting as it found it (what later steps expect).
import { closeSettings, log, signInViaMock, signOut, signedInName, skip, sleep, until } from "./lib.mjs";

const ALICE = "Alice (testnet)";
const STAY_GUEST_MS = 30_000;
const keyOf = (url) => /\/v1\/contract\/web\/([^/]+)\//.exec(url)[1];

/** What A's native store holds now, read in Radica's frame after `loadAll()` (the host's current file): whether a
 *  session is there and the sound setting. Never the store itself. A host without `loadAll` (before TASK-114):
 *  what the document got at load, `fresh: false`. */
async function store(h) {
  const p = await h.page("A");
  await p.eval(`(() => {
    window.__e2eStore = null;
    const n = window.__radicaNative;
    if (!n || typeof n.getAll !== "function") { window.__e2eStore = { error: "no __radicaNative" }; return true; }
    // a host without TASK-114 has no loadAll: read what this document got (the launch copy), fresh = false
    const load = typeof n.loadAll === "function" ? n.loadAll() : Promise.resolve(false);
    load.then((fresh) => {
      try {
        const s = JSON.parse(n.getAll() || "{}");
        window.__e2eStore = { fresh, session: Object.prototype.hasOwnProperty.call(s, "radica_session"), sound: s.radica_sound_enabled ?? null };
      } catch (e) { window.__e2eStore = { error: "getAll: " + e.message }; }
    }, (e) => { window.__e2eStore = { error: "loadAll: " + String(e) }; });
    return true;
  })()`);
  const r = await until("A: native store read", () => p.eval(`window.__e2eStore`), 15_000, 200);
  if (r.error) throw new Error(`A: ${r.error}`);
  return r;
}

/** One `storage-read` round trip from the frame, timed (the reply is only counted, never read out). */
async function roundTripMs(h) {
  const p = await h.page("A");
  await p.eval(`(() => {
    window.__e2eRt = null;
    const t0 = performance.now();
    const on = (ev) => {
      if (ev.source !== window.parent || !ev.data || ev.data.__radica_storage__ !== true) return;
      window.removeEventListener("message", on);
      window.__e2eRt = { ms: Math.round(performance.now() - t0), ok: typeof ev.data.json === "string" };
    };
    window.addEventListener("message", on);
    parent.postMessage({ __radica_ipc__: true, msg: "storage-read" }, "*");
    return true;
  })()`);
  return until("A: storage-read reply", () => p.eval(`window.__e2eRt`), 10_000, 50);
}

/** Reload Radica in A the way `restart()` does (the shell's `navigate` to the plain address) and wait for the new
 *  document. Returns how long the new document took to be complete. */
async function reloadInApp(h, why) {
  const p = await h.page("A");
  const key = keyOf(h.urls.radica);
  const t0 = Date.now();
  await p.eval(`(() => {
    window.__e2eOldDoc = true;
    parent.postMessage({ __freenet_shell__: true, type: "navigate", href: ${JSON.stringify(h.urls.radica)} }, "*");
    return true;
  })()`);
  await until(`A: new document after the in-app reload (${why})`, () =>
    p.eval(`!window.__e2eOldDoc && document.readyState === "complete" && location.href.includes(${JSON.stringify(key)})`), 60_000, 250);
  const ms = Date.now() - t0;
  log(`A reloaded in-app (${why}): new document complete after ${ms} ms`);
  return ms;
}

/** Wait for the booted page to show either the guest banner or a signed-in name. */
async function bootState(h) {
  const p = await h.page("A");
  return until("A: page booted (guest banner or a name)", async () => {
    const name = await signedInName(h, "A").catch(() => null);
    if (name) return `signed-in:${name}`;
    return (await p.eval(`!!document.getElementById("guest-signin-btn")?.offsetParent`)) && "guest";
  }, 90_000);
}

/** The sound switch in Settings (`#settings-sound-toggle`), as the page shows it. */
async function soundSwitch(h) {
  const p = await h.page("A");
  return p.eval(`document.getElementById("settings-sound-toggle")?.checked ?? null`);
}

/** Flip the sound switch through Settings like a person; returns the new state. */
async function flipSound(h) {
  const p = await h.page("A");
  if (!(await p.eval(`!!document.getElementById("settings-sound-toggle")?.offsetParent`))) await p.clickElement("#settings-open-btn");
  await until("A: Settings' sound switch", () => p.eval(`!!document.getElementById("settings-sound-toggle")?.offsetParent`), 20_000);
  const before = await soundSwitch(h);
  await p.clickElement("#settings-sound-toggle");
  await until("A: sound switch flipped", async () => (await soundSwitch(h)) === !before, 10_000, 200);
  await closeSettings(h, "A");
  return !before;
}

/** Screenshot of A once the startup screen (`#boot-screen`, at most 8 s) is gone, so it shows the page itself. */
async function shot(h, name) {
  const p = await h.page("A");
  await until("A: startup screen gone", () => p.eval(`!document.getElementById("boot-screen")`), 15_000, 250).catch(() => {});
  log(`screenshot: ${await h.screenshot("A", name)}`);
}

export default async (h) => {
  log(`Radica ${h.urls.radica}`);
  const p = await h.page("A");

  // 0. A launched with Alice's stored session (the state e2e-signin leaves)
  const launch = await store(h);
  if (!launch.session) skip(h, "A did not launch with a stored session: run after e2e-signin, without --fresh");
  await until(`A: restored as ${ALICE}`, async () => (await signedInName(h, "A").catch(() => null)) === ALICE, 90_000);
  log(`A launched signed in as ${ALICE} (store: session ${launch.session}, sound ${launch.sound})`);
  const rt = await roundTripMs(h).catch((e) => ({ error: e.message }));
  log(rt.error ? `storage-read round trip: no reply (${rt.error})` : `storage-read round trip from the frame (already-loaded document): ${rt.ms} ms (reply ${rt.ok ? "holds the store" : "null"})`);
  await shot(h, "1-launched-alice");

  // 1. a setting changed during the run (non-sensitive: the "settings revert after a reload" half)
  const soundBefore = await soundSwitch(h);
  const soundNow = await flipSound(h);
  log(`A: sound switch ${soundBefore} -> ${soundNow}`);

  // 2. Sign Out (Identity -> Access & backup): restart() reloads the page in-app
  await signOut(h, "A");
  await shot(h, "2-signed-out");
  const afterSignOut = await store(h);
  if (afterSignOut.session) throw new Error("A: the store still holds radica_session right after Sign Out");
  if (afterSignOut.sound !== String(soundNow)) throw new Error(`A: sound setting after Sign Out is ${afterSignOut.sound}, want ${soundNow}`);

  // 3. another in-app reload: still a guest, no session in the store, the setting kept, for STAY_GUEST_MS
  await reloadInApp(h, "after Sign Out");
  const s3 = await bootState(h);
  if (s3 !== "guest") throw new Error(`A: after an in-app reload following Sign Out the page is ${s3} (want guest)`);
  const end = Date.now() + STAY_GUEST_MS;
  let checks = 0;
  while (Date.now() < end) {
    const name = await signedInName(h, "A").catch(() => null);
    const guestBtn = await p.eval(`!!document.getElementById("guest-signin-btn")?.offsetParent`).catch(() => false);
    if (name || !guestBtn) throw new Error(`A: signed back in as ${name ?? "(guest banner gone)"} after ${checks} checks`);
    checks++;
    await sleep(2000);
  }
  const s3store = await store(h);
  if (!s3store.fresh) throw new Error("A: loadAll() did not get the host's current file (launch copy kept)");
  if (s3store.session) throw new Error("A: radica_session is back in the store after the reload");
  if (s3store.sound !== String(soundNow)) throw new Error(`A: the sound setting reverted to ${s3store.sound} after the reload`);
  if ((await soundSwitch(h)) !== soundNow) throw new Error("A: Settings shows the launch-time sound setting after the reload");
  log(`A stayed a guest for ${STAY_GUEST_MS / 1000} s after an in-app reload (${checks} checks); no session in the store; sound ${s3store.sound}`);
  await shot(h, "3-guest-after-reload");

  // 4. a new sign-in sticks across an in-app reload too
  await signInViaMock(h, "A", ALICE);
  await sleep(2500); // the page's write debounce (SafeStorage.SYNC_DELAY_MS 1 s): the bare navigate below does not flush
  await reloadInApp(h, "after signing in again");
  const s4 = await bootState(h);
  if (s4 !== `signed-in:${ALICE}`) throw new Error(`A: after signing in again and reloading the page is ${s4}`);
  const s4store = await store(h);
  if (!s4store.session) throw new Error("A: no radica_session in the store after signing in again and reloading");
  log(`A is ${ALICE} again after an in-app reload`);
  await shot(h, "4-alice-after-reload");

  // 5. put the sound setting back as found, and check it is written
  if (soundBefore !== null && (await soundSwitch(h)) !== soundBefore) {
    await flipSound(h);
    await sleep(2500);
    const s5 = await store(h);
    if (s5.sound !== String(soundBefore)) throw new Error(`A: sound setting not restored (${s5.sound})`);
    log(`A: sound switch back to ${soundBefore}`);
  }
  log("PASS: Sign Out sticks across in-app reloads, settings survive them, a new sign-in sticks");
};

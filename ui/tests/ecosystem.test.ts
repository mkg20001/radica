import test from "node:test";
import assert from "node:assert/strict";
import {
  ECOSYSTEM,
  LAUNCHER_APPS,
  ecosystemFooter,
  ecosystemCard,
  SUPPORT_URL,
  DONATE_URL,
  supportPageHtml,
  ORTO_SITE,
  hrefOf,
  appId,
  normalizeSiteKey,
  customRecordToApp,
  filterLauncherApps,
  ORTO_MINI_APPS,
} from "../src/ecosystem.ts";

test("ecosystem: includes all requested projects", () => {
  const names = ECOSYSTEM.map((e) => e.name);
  assert.ok(names.includes("River"));
  const river = ECOSYSTEM.find((e) => e.name === "River");
  assert.equal(river?.key, "raAqMhMG7KUpXBU2SxgCQ3Vh4PYjttxdSWd9ftV7RLv");
  assert.equal(river?.category, "affiliated");
  assert.equal(river?.builtInBtn, undefined);
  assert.equal(hrefOf(river!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/raAqMhMG7KUpXBU2SxgCQ3Vh4PYjttxdSWd9ftV7RLv/#/");
  assert.ok(names.includes("Viso"));
  assert.ok(names.includes("FreeTunes"));
  const freetunes = ECOSYSTEM.find((e) => e.name === "FreeTunes");
  assert.equal(freetunes?.key, "HiAQ4ucHkDKw6ShMa9ipX73h9XxdyGD5cN2DSW78Mqev");
  assert.ok(names.includes("FreePolls"));
  assert.ok(names.includes("FreeNames"));
  assert.ok(names.includes("Delta"));
  assert.ok(names.includes("Orto"));
  assert.ok(names.includes("Asocial"));
  const asocial = ECOSYSTEM.find((e) => e.name === "Asocial");
  assert.equal(asocial?.repo, "https://gitlab.com/porky11/asocial");
  assert.equal(asocial?.key, "BhhLhAiMAcZaSEJ31Zwri59D3F3E112DY6w3J51iLJT9");
  assert.ok(names.includes("Fisherman's Horizon"));
  const fh = ECOSYSTEM.find((e) => e.name === "Fisherman's Horizon");
  assert.equal(fh?.key, "GyMDcXWozt4JNAz7mwPSpt9hjNyvijQRe4JhXzPAXPWm");
  assert.equal(fh?.repo, "https://github.com/scobru/FH");
  const orto = ECOSYSTEM.find((e) => e.name === "Orto");
  assert.equal(orto?.key, "9eBjDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERds4yZ");
  assert.equal(ORTO_SITE, "9eBjDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERds4yZ");

  assert.ok(names.includes("FreeHole"));
  const freehole = ECOSYSTEM.find((e) => e.name === "FreeHole");
  assert.equal(freehole?.key, "6d7GS576m4QBnsHh6fjdYYJfBZbCkR1W7Cu2xaqa78sp");
  assert.equal(freehole?.repo, "https://github.com/scobru/freehole");
  assert.equal(freehole?.author, "by @scobru");

  assert.ok(names.includes("Freetree"));
  const freetree = ECOSYSTEM.find((e) => e.name === "Freetree");
  assert.equal(freetree?.key, "4SC5QCzLzKWH9BSFFybivTynfBRkPw3PtXwegjXbPm8x");
  assert.equal(freetree?.repo, "https://github.com/scobru/freetree");
  assert.equal(freetree?.author, "by @scobru");

  assert.ok(names.includes("Aula"));
  const spore = ECOSYSTEM.find((e) => e.name === "Spore")!;
  assert.equal(spore.repo, "https://github.com/scobru/spore/releases");
  assert.equal(spore.launcherLabel, "Radio");
  assert.equal(spore.category, "affiliated");
  // a desktop app: nothing to open on the node or the web, so every link is the releases page
  assert.equal(spore.key ?? spore.web, undefined);
  assert.equal(hrefOf(spore, "http://127.0.0.1:7509"), spore.repo);
  assert.ok(ecosystemCard("http://127.0.0.1:7509").includes(`href="${spore.repo}"`));
  const aula = ECOSYSTEM.find((e) => e.name === "Aula");
  assert.equal(aula?.key, "GbG8dmva2QsVJMqCnv9iTXwwdbVjKMfZcTRCF94oTUes");
  assert.equal(hrefOf(aula!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/GbG8dmva2QsVJMqCnv9iTXwwdbVjKMfZcTRCF94oTUes/#/");
  assert.equal(aula?.repo, "https://github.com/scobru/aula");
  assert.equal(aula?.author, "by @scobru");
  assert.equal(aula?.category, "affiliated");

  assert.ok(names.includes("Hive"));
  const hive = ECOSYSTEM.find((e) => e.name === "Hive");
  assert.equal(hive?.key, "AqiX61ZEVgTVWudkbTqDv8w57vsQ24ZhjytEGVwzas7A");
  assert.equal(hive?.author, "by @holdmylatte");
  assert.equal(hrefOf(hive!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/AqiX61ZEVgTVWudkbTqDv8w57vsQ24ZhjytEGVwzas7A/#/");

  const clover = ECOSYSTEM.find((e) => e.name === "Clover Search");
  assert.equal(clover?.launcherLabel, "Search");
  assert.equal(clover?.author, "by clover");
  assert.equal(clover?.repo, "https://github.com/free-network/clover-search");
  assert.equal(hrefOf(clover!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/933fpshxJ83kA3CAPRqLqqPJge1bbdbZtqLwDAfZsEvN/#/");

  const reader = ECOSYSTEM.find((e) => e.name === "Clover Reader");
  assert.equal(reader?.launcherLabel, "Feed Reader");
  assert.equal(reader?.author, "by clover");
  assert.equal(reader?.repo, "https://github.com/free-network/clover-reader");
  assert.equal(hrefOf(reader!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/74GCZ122m8rqodD3NH66jQk6gwYiCQHX9p8H2sfUw2us/#/");

  const portal = ECOSYSTEM.find((e) => e.name === "Fedlink Portal");
  assert.equal(portal?.web, undefined);
  assert.equal(hrefOf(portal!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/5XYeLigeakxWuvqwm31ejFjvv1Mb1oKFoEfxY7FWT5TM/#/");

  const fedlink = ECOSYSTEM.find((e) => e.name === "Fedlink");
  assert.equal(fedlink?.key, undefined);
  assert.equal(fedlink?.author, "by clover");
  assert.equal(fedlink?.repo, "https://github.com/free-network/fedlink");
  assert.equal(hrefOf(fedlink!, "http://127.0.0.1:7509"), "https://radica.freenet-fedlink.com");
  assert.match(ecosystemCard("http://127.0.0.1:7509"), /Fedlink<\/a>.*Outside Freenet/);
  assert.doesNotMatch(ecosystemCard("http://127.0.0.1:7509"), /Clover Search<\/a>[^<]*<span[^>]*>by clover<\/span><span class="eco-type-badge eco-type-web"/);

  const syrup = ECOSYSTEM.find((e) => e.name === "maplesyrup");
  assert.equal(syrup?.key, undefined);
  assert.equal(syrup?.web, "https://maplesyrup.space/");
  assert.equal(syrup?.category, "affiliated");
  assert.equal(syrup?.group, "communication");
  assert.match(syrup!.what, /third-party.*in clear/);
  assert.equal(hrefOf(syrup!, "http://127.0.0.1:7509"), "https://maplesyrup.space/");
  assert.match(ecosystemCard("http://127.0.0.1:7509"), /maplesyrup<\/a>.*Outside Freenet/);

  assert.ok(names.includes("Atlas"));
  const atlas = ECOSYSTEM.find((e) => e.name === "Atlas");
  assert.equal(atlas?.key, "771DvtPMwt2PumPyrFvsz7fpvU1gogcmb5qtS1yYEEH9");
  assert.equal(hrefOf(atlas!, "http://127.0.0.1:7509"), "http://127.0.0.1:7509/v1/contract/web/771DvtPMwt2PumPyrFvsz7fpvU1gogcmb5qtS1yYEEH9/#/");

  const liliput = ECOSYSTEM[ECOSYSTEM.length - 1];
  assert.equal(liliput.name, "Liliput");
  assert.equal(liliput.launcherLabel, "Android Launcher");
  assert.equal(liliput.repo, "https://github.com/scobru/liliput");
  assert.equal(liliput.author, "by @scobru");
  assert.equal(liliput.category, "affiliated");
  assert.equal(liliput.key ?? liliput.web, undefined);
  assert.equal(hrefOf(liliput, "http://127.0.0.1:7509"), "https://github.com/scobru/liliput");
  assert.ok(ecosystemCard("http://127.0.0.1:7509").includes(`href="${liliput.repo}"`));
  assert.ok(ecosystemFooter("http://127.0.0.1:7509").includes(`href="${liliput.repo}"`));
});

test("ecosystem: links use nodeOrigin for known contracts and repos for others", () => {
  const origin = "http://127.0.0.1:7509";
  const footer = ecosystemFooter(origin);
  assert.ok(footer.includes(`${origin}/v1/contract/web/`));
  assert.ok(footer.includes(`${origin}/v1/contract/web/9eBjDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERds4yZ/#/`));
  assert.ok(footer.includes(SUPPORT_URL));
  assert.ok(footer.includes("Support Radica"));
  assert.ok(footer.includes("Aula"));
  assert.ok(footer.includes("data-open-support"), "Become a Supporter opens the Support page");
  assert.ok(!footer.includes(DONATE_URL), "the footer no longer links out to the donate page");

  const card = ecosystemCard(origin);
  assert.ok(card.includes("Works with"));
  assert.ok(!card.includes("Buy me a coffee"), "support moved to its own page");
  assert.ok(!card.includes("eco-support-box"));
  assert.ok(!card.includes("eco-open-identity-support-btn"));
  assert.ok(card.includes("9eBjDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERds4yZ"));
  assert.ok(card.includes("by @scobru"));
  assert.ok(card.includes("Freenet core"));
  assert.ok(card.includes("by porky11"));
  assert.ok(card.includes("by @holdmylatte"));
  assert.ok(card.includes("Affiliated App"));
  assert.ok(card.includes("GbG8dmva2QsVJMqCnv9iTXwwdbVjKMfZcTRCF94oTUes"));
  assert.ok(card.includes("AqiX61ZEVgTVWudkbTqDv8w57vsQ24ZhjytEGVwzas7A"));
});

test("ecosystem launcher: normalizeSiteKey validates bare keys and contract URLs", () => {
  const sampleKey = "9eBjDkH6ZXA6ehUyWBBjT6Xg4tQE4ALZjSsgXERds4yZ";
  assert.equal(normalizeSiteKey(sampleKey), sampleKey);
  assert.equal(normalizeSiteKey(`http://127.0.0.1:7509/v1/contract/web/${sampleKey}/#/`), sampleKey);
  assert.equal(normalizeSiteKey("too-short"), "");
  assert.equal(normalizeSiteKey("invalid 0OIl spaces"), "");
});

test("ecosystem launcher: filterLauncherApps filters by tab/query, sorts pinned first, and converts custom records", () => {
  const origin = "http://127.0.0.1:7509";
  const custom = customRecordToApp({
    id: "CustomKey123456789ABCDEFGHJKLMNPQR",
    name: "Delta Mirror",
    what: "Custom Freenet wiki",
    key: "CustomKey123456789ABCDEFGHJKLMNPQR",
  });
  assert.equal(hrefOf(custom, origin), `${origin}/v1/contract/web/CustomKey123456789ABCDEFGHJKLMNPQR/#/`);
  assert.equal(custom.custom, true);

  const combined = [...ECOSYSTEM, custom];
  const pinned = new Set([appId(custom)]);
  const allPinnedFirst = filterLauncherApps(combined, { filter: "all", pinned });
  assert.equal(allPinnedFirst[0].name, "Delta Mirror");

  const onlyPinned = filterLauncherApps(combined, { filter: "pinned", pinned });
  assert.deepEqual(onlyPinned.map((a) => a.name), ["Delta Mirror"]);

  const builtIns = filterLauncherApps(LAUNCHER_APPS, { filter: "builtin" });
  assert.ok(builtIns.some((a) => a.name === "Moments" && a.builtInBtn === "open-media-btn"));
  assert.ok(builtIns.some((a) => a.name === "Communities" && a.builtInBtn === "open-communities-btn"));
  assert.ok(builtIns.some((a) => a.name === "Articles"));
  assert.ok(builtIns.some((a) => a.name === "Chat" && a.builtInBtn === "open-chat-btn"));
  assert.ok(!builtIns.some((a) => a.name === "River"));
  assert.ok(builtIns.some((a) => a.name === "Freenet Mail"));
  assert.ok(builtIns.some((a) => a.name === "FreeTunes"));

  const onNode = filterLauncherApps(combined, { filter: "node", query: "freehole" });
  assert.deepEqual(onNode.map((a) => a.name), ["FreeHole"]);
});

test("ecosystem launcher: Orto mini-apps open one part of Orto with ?app= and keep distinct ids", () => {
  const origin = "http://127.0.0.1:7509";
  const cal = ORTO_MINI_APPS.find((a) => a.name === "Orto Calendar")!;
  assert.equal(hrefOf(cal, origin), `${origin}/v1/contract/web/${ORTO_SITE}/?app=calendar#/`);
  assert.deepEqual(ORTO_MINI_APPS.map((a) => a.launcherLabel), ["Notes", "Calendar", "Tasks", "Contacts", "Files", "Secrets"]);
  for (const a of ORTO_MINI_APPS) {
    assert.equal(a.key, ORTO_SITE);
    assert.equal(a.author, "by @scobru");
    assert.equal(hrefOf(a, origin), `${origin}/v1/contract/web/${ORTO_SITE}/?${a.query}#/`);
  }

  // Organizer card unchanged: same URL and id, so saved pins still work.
  const organizer = ECOSYSTEM.find((a) => a.name === "Orto")!;
  assert.equal(organizer.query, undefined);
  assert.equal(appId(organizer), ORTO_SITE);
  assert.equal(hrefOf(organizer, origin), `${origin}/v1/contract/web/${ORTO_SITE}/#/`);

  const ids = LAUNCHER_APPS.map(appId);
  assert.equal(new Set(ids).size, ids.length, "appId unique across LAUNCHER_APPS");

  const at = LAUNCHER_APPS.indexOf(organizer);
  assert.deepEqual(LAUNCHER_APPS.slice(at + 1, at + 1 + ORTO_MINI_APPS.length), ORTO_MINI_APPS);
  assert.equal(LAUNCHER_APPS.filter((a) => a.key === ORTO_SITE).length, 7);
  assert.ok(!ECOSYSTEM.some((a) => a.query));
  assert.ok(!ecosystemFooter(origin).includes("?app="));

  assert.ok(filterLauncherApps(LAUNCHER_APPS, { query: "calendar" }).some((a) => a.name === "Orto Calendar"));

  const pinned = new Set([appId(cal)]);
  assert.deepEqual(filterLauncherApps(LAUNCHER_APPS, { filter: "pinned", pinned }).map((a) => a.name), ["Orto Calendar"]);
  // Pinning the Organizer pins only the Organizer, not its mini-apps.
  assert.deepEqual(filterLauncherApps(LAUNCHER_APPS, { filter: "pinned", pinned: new Set([ORTO_SITE]) }).map((a) => a.name), ["Orto"]);
});

test("support page: why, real costs, how, perks, transparency, Identity button", () => {
  const html = supportPageHtml();
  for (const s of [DONATE_URL, SUPPORT_URL, "https://github.com/scobru/radica", "no ads", "open source",
    "Freenet node", "attester", "libp2p-rtc relay", "OpenRouter", "The Gardener", "Viso PoH", "Verified GitHub", "Verified Google", "Development time", "companion apps",
    "testnet-note", "Base Sepolia", "zero-knowledge", "Supporter badge", "Greenhouse", "Instant trust",
    "not a purchase", "not refundable", "public log", 'id="support-open-identity-btn"']) {
    assert.ok(html.includes(s), `missing: ${s}`);
  }
  assert.ok(!html.includes("Matrix"), "the Matrix bridge is not a listed cost");
  assert.doesNotMatch(html, /\$\s?\d|\d\s?(USD|EUR|€)/, "no amounts");
  assert.equal((html.match(/target="_blank"/g) || []).length, 3, "donate, coffee, GitHub open outside");
  assert.equal(supportPageHtml(), html, "static: same text every call");
});

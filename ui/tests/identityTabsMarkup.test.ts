// Identity & keys split into tabs (TASK-089): reorganise only, so every pre-existing id must survive, in its tab.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleKeyboardShortcut } from "../src/shortcuts.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const html = read("../index.html").replace(/<!--[\s\S]*?-->/g, "");
const identityTs = read("../src/identity.ts");
const mainTs = read("../src/main.ts");

/** The whole `<div id=...>…</div>` element, found by balancing div tags. */
function element(id: string): string {
  const at = html.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `missing #${id}`);
  const start = html.lastIndexOf("<div", at);
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (!depth) return html.slice(start, re.lastIndex);
  }
  throw new Error(`#${id} is not closed`);
}
const ids = (s: string) => [...s.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const openTag = (id: string) => html.match(new RegExp(`<[a-z]+\\b[^>]*\\sid="${id}"[^>]*>`))![0];

const TABS: Record<string, string> = {
  profile: `identity-active-card identity-type-badge identity-status-desc identity-persona-name identity-pubkey-val
    identity-handle-section identity-handle-badge identity-handle-val identity-copy-handle-btn identity-handle-input
    identity-handle-claim-btn identity-handle-status`,
  access: `identity-key-section identity-backup-actions id-show-key-btn id-download-key-btn id-signout-btn id-secret-key-display
    identity-viso-actions id-viso-signout-btn identity-state-backup-section id-backup-download-btn id-backup-restore-btn
    id-backup-file id-maintainer-notice-box id-notice-announce-btn id-notice-clear-btn identity-viso-signin-section
    viso-url-input viso-signin-btn viso-use-official-btn viso-status-msg identity-create-section create-new-key-btn
    local-create-msg import-key-input import-key-btn local-import-msg identity-settings-link id-open-settings-btn`,
  devices: `identity-devices-section identity-devices-list`,
  // TASK-105 ui-1, plus ui-3's fedi-account-error
  fediverse: `fedi-guest-note fedi-account-box fedi-bridge-section fedi-bridge-status fedi-bridge-domain fedi-refresh-btn
    fedi-open-settings-btn fedi-claim-section fedi-handle-val fedi-copy-handle-btn fedi-claim-btn fedi-claim-status
    fedi-manual-claim fedi-manual-handle-input fedi-manual-claim-btn fedi-follow-section fedi-follow-form fedi-follow-input
    fedi-follow-btn fedi-follow-error fedi-follow-hint fedi-account-error fedi-alias-section fedi-alias-form fedi-alias-input
    fedi-alias-btn fedi-alias-status fedi-alias-hint fedi-following-section fedi-following-count fedi-following-list
    fedi-following-empty fedi-followers-section fedi-followers-count fedi-followers-list fedi-followers-empty`,
  extra: `identity-fmail-section fmail-alias-input fmail-save-alias-btn fmail-inbox-val fmail-key-words-badge
    fmail-contact-card-val fmail-address-val fmail-copy-inbox-btn fmail-copy-card-btn fmail-copy-recovery-btn
    fmail-download-backup-btn fmail-open-app-link fmail-status-msg supporter-section supporter-active-badge-card
    supporter-active-badge-label supporter-clear-btn supporter-active-details supporter-public-toggle supporter-donate-link
    redeem-receipt-input redeem-receipt-btn redeem-receipt-msg ghostkey-box ghostkey-get-link ghostkey-status
    ghostkey-verify-btn ghostkey-remove-btn ghostkey-msg poh-box poh-status poh-verify-btn poh-remove-btn poh-msg
    delegation-box delegation-status delegation-proof-input delegation-link-btn delegation-remove-btn delegation-msg
    supporter-wall`,
};

test("identity tabs: every id is unique and sits in its tab panel", () => {
  const all = ids(html);
  const modal = ids(element("identity-modal"));
  for (const id of modal) assert.equal(all.filter((x) => x === id).length, 1, `duplicate #${id}`);
  for (const id of ["id-browse-readonly-btn", "identity-close-btn", "identity-tabs"]) assert.ok(modal.includes(id), id);
  for (const [tab, list] of Object.entries(TABS)) {
    const inside = ids(element(`identity-panel-${tab}`)).slice(1);
    assert.deepEqual(inside.sort(), list.split(/\s+/).sort(), `panel ${tab}`);
  }
});

test("identity tabs: ARIA wiring, initial state, Messenger hiding", () => {
  assert.match(openTag("identity-tabs"), /role="tablist"/);
  for (const tab of Object.keys(TABS)) {
    const button = openTag(`identity-tab-${tab}`);
    const panel = openTag(`identity-panel-${tab}`);
    assert.match(button, /role="tab"/);
    assert.match(button, new RegExp(`data-identity-tab="${tab}"`));
    assert.match(button, new RegExp(`aria-controls="identity-panel-${tab}"`));
    assert.match(button, new RegExp(`aria-selected="${tab === "profile"}"`));
    assert.match(panel, /role="tabpanel"/);
    assert.match(panel, new RegExp(`aria-labelledby="identity-tab-${tab}"`));
    assert.equal(/\shidden[\s>]/.test(panel), tab !== "profile", `panel ${tab} start state`);
  }
  for (const id of ["identity-tab-extra", "identity-panel-extra", "identity-fmail-section", "supporter-section"]) {
    assert.match(openTag(id), /class="[^"]*messenger-hide/, id);
  }
  // the Fediverse tab shows in Messenger too (TASK-105)
  for (const id of ["identity-tab-fediverse", "identity-panel-fediverse"]) assert.doesNotMatch(openTag(id), /messenger-hide/, id);
});

test("identity tabs: handlers and deep links", () => {
  assert.doesNotMatch(identityTs, /addEventListener\("click", openIdentityModal\)/); // MouseEvent must not become the tab
  assert.match(identityTs, /identity-key-section"\)!\.hidden = !S\.currentIdentity/);
  assert.match(mainTs, /openIdentityModal\("extra"\);\s*supSec\?\.scrollIntoView/);
  assert.match(mainTs, /"pp-backup-btn"\)!\.addEventListener\("click", \(\) => openIdentityModal\("access"\)\)/);
});

test("identity tabs: the global shortcut handler leaves arrow keys on a focused tab alone", () => {
  const previous = (globalThis as any).document;
  (globalThis as any).document = {
    getElementById: (id: string) => (id === "identity-modal" ? { style: { display: "flex" } } : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { getAttribute: () => null },
  };
  try {
    const target = { tagName: "BUTTON", getAttribute: (n: string) => (n === "role" ? "tab" : null), closest: () => null };
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
      let prevented = false;
      const handled = handleKeyboardShortcut({ key, target, preventDefault: () => (prevented = true) } as any);
      assert.equal(handled, false, key);
      assert.equal(prevented, false, key);
    }
  } finally {
    (globalThis as any).document = previous;
  }
});

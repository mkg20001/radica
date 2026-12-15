// Identity & keys and Settings modals: key create / import / download, sign-in / sign-out, Freenet Mail section, @handle.
// Moved out of main.ts (TASK-048); initIdentity runs where the block was. Secret state stays in main.ts, see deps.state.
import { toggleShortcutsModal } from "./shortcuts";
import { personaName } from "./crypto";
import { nodeOrigin } from "./caption.ts";
import { deriveMailIdentity, downloadIdentityBackup, sanitizeMailAlias, FREENET_MAIL_CONTAINER_KEY, type FreenetMailIdentity } from "./freenetMail.ts";
import { confirmDialog, promptDialog, showToast } from "./dialogs.ts";
import { resolveMailAlias } from "./mailClient.ts";
import { shortenKey } from "./html.ts";
import { startSignIn, officialViso, createLocalIdentity, localIdentityKey, signOut, goTo, restart } from "./whoiam";
import { resolveLocalSeedInput } from "./nostrImport";
import { freenet } from "./freenet";
import { normalizeHandle } from "./handles.ts";
import { renderIcon } from "./icons";
import { getNativeAppVersion, openExternalUrl } from "./platformBridge.ts";
import { safeStorage } from "./storage";
import { backupFilename, dismissedNoticeId, dismissNotice } from "./stateBackup.ts";
import { withBusy } from "./busy.ts";
import { RADICA_MAINTAINER } from "./types.ts";
import type { UserIdentity, ProfileInfo } from "./types.ts";
import { renderSupporterStatus } from "./supporterPanel.ts";
import { isSoundEnabled, toggleSoundEnabled } from "./sound.ts";
import { checkNativeAppUpdate, getAppVersion, GITHUB_RELEASES_PAGE } from "./versionCheck.ts";
import { renderMailList, updateMailBadges } from "./mailGlue.ts";
import { stopFediverse } from "./fediGlue.ts";
import { isIdentityTab, nextIdentityTab, resolveIdentityTab, visibleIdentityTabs, type IdentityTab, type IdentityTabContext } from "./identityTabs.ts";

/** main.ts state the block reads and writes: live getters/setters, the variables stay in main.ts. */
export interface IdentityState {
  readonly currentIdentity: UserIdentity | null;
  readonly currentProfile: ProfileInfo | null;
  currentFmailIdentity: FreenetMailIdentity | null;
}

/** What the block needs from main.ts. */
export interface IdentityDeps {
  state: IdentityState;
  isMessengerMode(): boolean;
  updateNotifsSoundBtn(): void;
  getOrDeriveFmailIdentity(): FreenetMailIdentity | null;
  openIdentityBtn: HTMLButtonElement | null;
  identityModal: HTMLElement;
  settingsModal: HTMLElement;
  settingsSoundToggle: HTMLInputElement | null;
  sidebarHandle: HTMLElement | null;
  mailUserAddressDisplay: HTMLElement | null;
  onBackupImported(): void;
}

let S: IdentityState;
let isMessengerMode: IdentityDeps["isMessengerMode"];
let identityModal: HTMLElement;
let settingsModal: HTMLElement;
let settingsSoundToggle: HTMLInputElement; // non-null type: see the lookups note

// Elements only this block uses that its functions read (looked up in initIdentity). Some are typed non-null:
// as main.ts consts, TS narrowed them inside closures under their `if (el)` guards; the runtime null checks are unchanged.

let identityCloseBtn: HTMLButtonElement;
let idBrowseReadonlyBtn: HTMLButtonElement | null;
let identityTypeBadge: HTMLElement;
let identityPersonaName: HTMLElement;
let identityPubkeyVal: HTMLElement;
let identityBackupActions: HTMLElement;
let identityVisoActions: HTMLElement;
let idShowKeyBtn: HTMLButtonElement;
let idSecretKeyDisplay: HTMLElement;
let visoUrlInput: HTMLInputElement;
let visoStatusMsg: HTMLElement;
let localCreateMsg: HTMLElement;
let localImportMsg: HTMLElement;
let identityFmailSection: HTMLElement | null;
let fmailAliasInput: HTMLInputElement | null;
let fmailInboxVal: HTMLElement | null;
let fmailContactCardVal: HTMLElement | null;
let fmailKeyWordsBadge: HTMLElement | null;
let fmailAddressVal: HTMLElement | null;
let fmailOpenAppLink: HTMLAnchorElement | null;
let fmailStatusMsg: HTMLElement | null;

// ---- Identity & Key Management Modal ----

/** The Devices section of Identity & keys: my announced device keys, and a Revoke button on each but this device's own. */
async function renderDevices(): Promise<void> {
  const box = document.getElementById("identity-devices-list");
  if (!box) return;
  const me = S.currentIdentity?.pubkey;
  const list = me ? await freenet.ownDevices().catch(() => []) : [];
  if (S.currentIdentity?.pubkey !== me) return; // signed out or switched while the log loaded
  box.innerHTML = list.length
    ? ""
    : `<span style="color: var(--text-muted);">No device has announced a key yet.</span>`;
  for (const d of list) {
    const row = document.createElement("div");
    row.style.cssText = "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;";
    row.innerHTML = `<code>${d.key.slice(0, 12)}…</code>${d.secret ? `<span class="identity-badge">Secret Chats</span>` : ""}<span style="color: var(--text-muted);">last heard ${new Date(d.seen).toISOString().slice(0, 10)}</span>${d.current ? `<span class="identity-badge local">This device</span>` : ""}`;
    if (!d.current) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary btn-sm";
      btn.style.cssText = "color: var(--danger); margin-left: auto;";
      btn.textContent = "Revoke";
      btn.onclick = async () => {
        if (!(await confirmDialog(`Revoke ${d.key.slice(0, 12)}…? It stops receiving new messages, for good: it keeps what it already has and can only come back with a new key.`, { danger: true }))) return;
        btn.disabled = true;
        try {
          await freenet.revokeDevice(d.key);
          showToast("Device revoked", "info");
        } catch (e) {
          showToast((e as Error).message || "Could not revoke", "error");
        }
        void renderDevices();
      };
      row.appendChild(btn);
    }
    box.appendChild(row);
  }
}

/** The slim warning on Feed and Messenger, while a migration notice is live and not dismissed. */
export function renderMigrationBanners() {
  const notice = freenet.migrationNotice();
  const show = !!notice && notice.id !== dismissedNoticeId(safeStorage);
  const text = show
    ? notice.text + (notice.migrateAt ? ` (migration: ${new Date(notice.migrateAt).toLocaleDateString()})` : "")
    : "";
  document.querySelectorAll<HTMLElement>(".migration-banner").forEach((el) => {
    el.hidden = !show;
    el.querySelector(".migration-banner-text")!.textContent = text;
    const action = el.querySelector<HTMLButtonElement>(".migration-banner-action")!;
    action.textContent = S.currentIdentity ? "Download backup" : "Sign in to back up";
  });
}

function downloadStateBackup() {
  try {
    const backup = freenet.exportBackup();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: "application/json" }));
    a.download = backupFilename(backup.pubkey);
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("Backup downloaded. Keep it private: it holds your chats, room keys and mail.", "warning");
  } catch (e) {
    showToast((e as Error).message || "Could not create the backup", "error");
  }
}

function initStateBackup(onImported: () => void) {
  const restoreBtn = document.getElementById("id-backup-restore-btn");
  const file = document.getElementById("id-backup-file") as HTMLInputElement | null;
  document.getElementById("id-backup-download-btn")?.addEventListener("click", downloadStateBackup);
  restoreBtn?.addEventListener("click", () => file?.click());
  file?.addEventListener("change", async () => {
    const picked = file.files?.[0];
    file.value = ""; // the same file can be picked again
    if (!picked) return;
    try {
      const res = await withBusy(restoreBtn, "Restoring…", async () => freenet.importBackup(await picked.text()));
      onImported();
      const skipped = res.skipped ? ` ${res.skipped} item(s) were skipped.` : "";
      if (res.published) showToast(`Backup restored and sent to the network.${skipped}`, res.skipped ? "warning" : "info", 8000);
      else showToast(`Backup restored on this device, but not all of it reached the network. Restore the same file again once connected.${skipped}`, "warning", 15000);
    } catch (e) {
      showToast((e as Error).message || "Could not restore the backup", "error");
    }
  });

  // delegated: the Messenger banner lives in a shell mounted by script
  document.addEventListener("click", (ev) => {
    const target = ev.target as Element;
    if (target.closest(".migration-banner-action")) {
      if (S.currentIdentity) downloadStateBackup();
      else openIdentityModal();
    } else if (target.closest(".migration-banner-dismiss")) {
      const notice = freenet.migrationNotice();
      if (notice) dismissNotice(safeStorage, notice.id);
      renderMigrationBanners();
    }
  });

  document.getElementById("id-notice-announce-btn")?.addEventListener("click", async () => {
    const text = await promptDialog("Migration notice text shown to everyone", {
      defaultValue: "Radica contracts are migrating soon. Download a backup of your data.",
    });
    if (!text?.trim()) return;
    const answer = await promptDialog("Days until the migration", { defaultValue: "3" });
    if (answer === null) return;
    const days = Number(answer);
    if (!(days > 0)) return showToast("Enter a number of days greater than 0", "error");
    const migrateAt = Date.now() + days * 86_400_000;
    try {
      // the banner stays one more day, for whoever comes back right after
      await freenet.announceMigrationNotice({ text, migrateAt, expiresAt: migrateAt + 86_400_000 });
      showToast("Migration notice published", "info");
    } catch (e) {
      showToast((e as Error).message || "Could not publish the notice", "error");
    }
    renderMigrationBanners();
  });
  document.getElementById("id-notice-clear-btn")?.addEventListener("click", async () => {
    if (!(await confirmDialog("Remove the migration banner for everyone?"))) return;
    try {
      await freenet.clearMigrationNotice();
      showToast("Migration notice cleared", "info");
    } catch (e) {
      showToast((e as Error).message || "Could not clear the notice", "error");
    }
    renderMigrationBanners();
  });
}

let activeTab: IdentityTab = "profile"; // in memory only: every open starts from the default or the requested tab

const identityTabContext = (): IdentityTabContext => ({ signedIn: !!S.currentIdentity, messenger: isMessengerMode() });

function showIdentityTab(tab: IdentityTab) {
  const changed = document.getElementById(`identity-tab-${tab}`)?.getAttribute("aria-selected") !== "true";
  activeTab = tab;
  document.querySelectorAll<HTMLElement>("#identity-tabs [data-identity-tab]").forEach((button) => {
    const selected = button.dataset.identityTab === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(`identity-panel-${button.dataset.identityTab}`)!.hidden = !selected;
  });
  const card = identityModal.querySelector<HTMLElement>(".identity-modal-card");
  if (changed && card) card.scrollTop = 0;
}

function applyIdentityTabs() {
  const ctx = identityTabContext();
  const visible = visibleIdentityTabs(ctx);
  document.getElementById("identity-tabs")!.hidden = visible.length <= 1;
  document.querySelectorAll<HTMLElement>("#identity-tabs [data-identity-tab]").forEach((button) => {
    button.hidden = !visible.includes(button.dataset.identityTab as IdentityTab);
  });
  // Fediverse tab: a guest sees why there is nothing to do yet (TASK-105)
  const fediGuest = document.getElementById("fedi-guest-note");
  const fediAccount = document.getElementById("fedi-account-box");
  if (fediGuest) fediGuest.hidden = ctx.signedIn;
  if (fediAccount) fediAccount.hidden = !ctx.signedIn;
  showIdentityTab(resolveIdentityTab(activeTab, ctx));
}

function initIdentityTabs() {
  const tablist = document.getElementById("identity-tabs");
  tablist?.addEventListener("click", (e) => {
    const tab = (e.target as Element).closest<HTMLElement>("[data-identity-tab]")?.dataset.identityTab;
    if (isIdentityTab(tab)) showIdentityTab(tab);
  });
  tablist?.addEventListener("keydown", (e) => {
    const next = nextIdentityTab(activeTab, e.key, identityTabContext());
    if (!next) return;
    e.preventDefault();
    showIdentityTab(next);
    document.getElementById(`identity-tab-${next}`)?.focus();
  });
}

export function renderIdentityModal() {
  const canBrowseGuest = !S.currentIdentity && !isMessengerMode();
  identityCloseBtn.style.display = S.currentIdentity || canBrowseGuest ? "" : "none"; // nothing to go back to before signing in in Messenger
  if (idBrowseReadonlyBtn) idBrowseReadonlyBtn.hidden = !canBrowseGuest;
  if (!S.currentIdentity) {
    identityPersonaName.textContent = "Not signed in";
    identityPubkeyVal.textContent = "Choose how to sign in below.";
    identityTypeBadge.className = "identity-badge";
    identityTypeBadge.textContent = "● No identity";
    identityBackupActions.style.display = "none";
    identityVisoActions.style.display = "none";
  } else if (S.currentIdentity.type === "viso") {
    identityPersonaName.textContent = S.currentIdentity.personaName || personaName(S.currentIdentity.pubkey);
    identityPubkeyVal.textContent = S.currentIdentity.pubkey;
    identityTypeBadge.className = "identity-badge viso";
    identityTypeBadge.textContent = "● Viso Persona";
    identityBackupActions.style.display = "none";
    identityVisoActions.style.display = "flex";
  } else {
    identityPersonaName.textContent = S.currentIdentity.personaName || personaName(S.currentIdentity.pubkey);
    identityPubkeyVal.textContent = S.currentIdentity.pubkey;
    identityTypeBadge.className = "identity-badge local";
    identityTypeBadge.textContent = "● Local Keypair";
    identityBackupActions.style.display = "flex";
    identityVisoActions.style.display = "none";
    idSecretKeyDisplay.style.display = "none";
    idSecretKeyDisplay.textContent = localIdentityKey() || "";
    idShowKeyBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("eye", { className: "icon-sm" })} <span>Show Secret Key</span></span>`;
  }

  visoUrlInput.value = safeStorage.getItem("radica_viso_url") || safeStorage.getItem("spruce_viso_url") || officialViso();
  visoStatusMsg.textContent = "";
  localCreateMsg.textContent = "";
  localImportMsg.textContent = "";

  void renderDevices();
  document.getElementById("identity-key-section")!.hidden = !S.currentIdentity;
  document.getElementById("identity-state-backup-section")!.hidden = !S.currentIdentity;
  document.getElementById("id-maintainer-notice-box")!.hidden = S.currentIdentity?.pubkey !== RADICA_MAINTAINER;
  renderMigrationBanners();

  // Update Radica @handle section
  const idHandleVal = document.getElementById("identity-handle-val");
  const idCopyHandleBtn = document.getElementById("identity-copy-handle-btn") as HTMLButtonElement | null;
  const idHandleInput = document.getElementById("identity-handle-input") as HTMLInputElement | null;
  const idHandleStatus = document.getElementById("identity-handle-status");
  if (idHandleVal) {
    if (!S.currentIdentity) {
      idHandleVal.textContent = "None (sign in first)";
      if (idCopyHandleBtn) idCopyHandleBtn.style.display = "none";
    } else {
      const activeH = freenet.handleOf(S.currentIdentity.pubkey);
      if (activeH) {
        idHandleVal.textContent = `@${activeH}`;
        if (idCopyHandleBtn) {
          idCopyHandleBtn.style.display = "inline-flex";
          idCopyHandleBtn.onclick = () => {
            void navigator.clipboard.writeText(`@${activeH}`);
            showToast(`Copied @${activeH} to clipboard`, "info");
          };
        }
        if (idHandleInput && !idHandleInput.value) idHandleInput.value = activeH;
        if (idHandleStatus) idHandleStatus.textContent = `Active handle @${activeH} registered on Freenet. Leave empty and click Register to release.`;
      } else {
        idHandleVal.textContent = "No @handle registered";
        if (idCopyHandleBtn) idCopyHandleBtn.style.display = "none";
        if (idHandleStatus) idHandleStatus.textContent = "3-30 chars: lowercase letters, numbers, hyphens and underscores. First-come, first-served on Freenet.";
      }
    }
  }

  // Update Freenet Mail section
  if (identityFmailSection) {
    if (!isMessengerMode() && S.currentIdentity && S.currentIdentity.secretKey && S.currentIdentity.secretKey.length >= 32) {
      try {
        const alias = resolveMailAlias(S.currentIdentity.pubkey, S.currentIdentity.personaName, S.currentProfile?.display_name);
        S.currentFmailIdentity = deriveMailIdentity(alias, S.currentIdentity.secretKey);
        identityFmailSection.style.display = "block";
        if (fmailAliasInput) {
          fmailAliasInput.value = S.currentFmailIdentity.alias;
        }
        if (fmailInboxVal) {
          fmailInboxVal.textContent = S.currentFmailIdentity.inboxAddress;
        }
        if (fmailContactCardVal) {
          fmailContactCardVal.textContent = S.currentFmailIdentity.contactCard;
        }
        if (fmailKeyWordsBadge) {
          fmailKeyWordsBadge.textContent = `key: ${S.currentFmailIdentity.fingerprintShort}`;
        }
        if (fmailAddressVal) {
          fmailAddressVal.textContent = `${S.currentFmailIdentity.alias}@${S.currentFmailIdentity.inboxAddress}`;
        }
        if (fmailOpenAppLink) {
          fmailOpenAppLink.href = `${nodeOrigin()}/v1/contract/web/${FREENET_MAIL_CONTAINER_KEY}/#/`;
        }
        if (fmailStatusMsg) {
          fmailStatusMsg.textContent = "";
        }
      } catch (err) {
        console.warn("[Freenet Mail] identity derivation error:", err);
        identityFmailSection.style.display = "none";
      }
    } else {
      identityFmailSection.style.display = "none";
    }
  }

  if (!isMessengerMode()) {
    renderSupporterStatus();
    updateMailBadges();
  }
  applyIdentityTabs();
}

export function openIdentityModal(tab?: IdentityTab) {
  activeTab = resolveIdentityTab(tab, identityTabContext());
  renderIdentityModal();
  identityModal.style.display = "flex";
  identityModal.scrollTop = 0;
  const card = identityModal.querySelector<HTMLElement>(".identity-modal-card");
  if (card) card.scrollTop = 0;
}

export function openSettingsModal() {
  if (settingsSoundToggle) {
    settingsSoundToggle.checked = isSoundEnabled();
  }
  settingsModal.style.display = "flex";
  settingsModal.scrollTop = 0;
  const card = settingsModal.querySelector<HTMLElement>(".identity-modal-card");
  if (card) card.scrollTop = 0;
}

const handleSignOut = async () => {
  const isLocal = S.currentIdentity?.type === "local";
  if (
    isLocal &&
    !(await confirmDialog(
      "Signing out deletes this key from this browser. Without your backup file or key, this identity cannot be recovered. Are you sure you want to sign out?", { danger: true }
    ))
  ) {
    return;
  }
  await stopFediverse(); // TASK-105/112: stop polling the fediverse bridge, drop this persona's bridge cache and claim marker
  await signOut();
  restart();
};

export function initIdentity(deps: IdentityDeps) {
  S = deps.state;
  ({ isMessengerMode, identityModal, settingsModal } = deps);
  settingsSoundToggle = deps.settingsSoundToggle as HTMLInputElement;
  const { updateNotifsSoundBtn, getOrDeriveFmailIdentity, openIdentityBtn, sidebarHandle, mailUserAddressDisplay } = deps;

  const guestSigninBtn = document.getElementById("guest-signin-btn") as HTMLButtonElement | null;
  identityCloseBtn = document.getElementById("identity-close-btn") as HTMLButtonElement;
  idBrowseReadonlyBtn = document.getElementById("id-browse-readonly-btn") as HTMLButtonElement | null;
  identityTypeBadge = document.getElementById("identity-type-badge") as HTMLElement;
  identityPersonaName = document.getElementById("identity-persona-name") as HTMLElement;
  identityPubkeyVal = document.getElementById("identity-pubkey-val") as HTMLElement;
  identityBackupActions = document.getElementById("identity-backup-actions") as HTMLElement;
  identityVisoActions = document.getElementById("identity-viso-actions") as HTMLElement;
  idShowKeyBtn = document.getElementById("id-show-key-btn") as HTMLButtonElement;
  const idDownloadKeyBtn = document.getElementById("id-download-key-btn") as HTMLButtonElement;
  idSecretKeyDisplay = document.getElementById("id-secret-key-display") as HTMLElement;
  const idSignoutBtn = document.getElementById("id-signout-btn") as HTMLButtonElement;
  const idVisoSignoutBtn = document.getElementById("id-viso-signout-btn") as HTMLButtonElement;
  visoUrlInput = document.getElementById("viso-url-input") as HTMLInputElement;
  const visoSigninBtn = document.getElementById("viso-signin-btn") as HTMLButtonElement;
  const visoUseOfficialBtn = document.getElementById("viso-use-official-btn") as HTMLButtonElement;
  visoStatusMsg = document.getElementById("viso-status-msg") as HTMLElement;
  const createNewKeyBtn = document.getElementById("create-new-key-btn") as HTMLButtonElement;
  localCreateMsg = document.getElementById("local-create-msg") as HTMLElement;
  const importKeyInput = document.getElementById("import-key-input") as HTMLInputElement;
  const importKeyBtn = document.getElementById("import-key-btn") as HTMLButtonElement;
  localImportMsg = document.getElementById("local-import-msg") as HTMLElement;
  const settingsOpenBtn = document.getElementById("settings-open-btn") as HTMLButtonElement | null;
  const settingsCloseBtn = document.getElementById("settings-close-btn") as HTMLButtonElement | null;
  const settingsShortcutsBtn = document.getElementById("settings-shortcuts-btn") as HTMLButtonElement | null;
  const idOpenSettingsBtn = document.getElementById("id-open-settings-btn") as HTMLButtonElement | null;
  const settingsToIdentityBtn = document.getElementById("settings-to-identity-btn") as HTMLButtonElement | null;
  identityFmailSection = document.getElementById("identity-fmail-section") as HTMLElement | null;
  fmailAliasInput = document.getElementById("fmail-alias-input") as HTMLInputElement | null;
  const fmailSaveAliasBtn = document.getElementById("fmail-save-alias-btn") as HTMLButtonElement | null;
  fmailInboxVal = document.getElementById("fmail-inbox-val") as HTMLElement | null;
  fmailContactCardVal = document.getElementById("fmail-contact-card-val") as HTMLElement | null;
  fmailKeyWordsBadge = document.getElementById("fmail-key-words-badge") as HTMLElement | null;
  fmailAddressVal = document.getElementById("fmail-address-val") as HTMLElement | null;
  const fmailCopyInboxBtn = document.getElementById("fmail-copy-inbox-btn") as HTMLButtonElement | null;
  const fmailCopyCardBtn = document.getElementById("fmail-copy-card-btn") as HTMLButtonElement | null;
  const fmailCopyRecoveryBtn = document.getElementById("fmail-copy-recovery-btn") as HTMLButtonElement | null;
  const fmailDownloadBackupBtn = document.getElementById("fmail-download-backup-btn") as HTMLButtonElement | null;
  fmailOpenAppLink = document.getElementById("fmail-open-app-link") as HTMLAnchorElement | null;
  fmailStatusMsg = document.getElementById("fmail-status-msg") as HTMLElement | null;

  initStateBackup(deps.onBackupImported);
  initIdentityTabs();

  if (openIdentityBtn) {
    openIdentityBtn.addEventListener("click", () => openIdentityModal());
  }

  identityCloseBtn.addEventListener("click", () => {
    identityModal.style.display = "none";
  });

  guestSigninBtn?.addEventListener("click", () => openIdentityModal());

  idBrowseReadonlyBtn?.addEventListener("click", () => {
    identityModal.style.display = "none";
  });

  if (settingsOpenBtn) {
    settingsOpenBtn.addEventListener("click", openSettingsModal);
  }

  if (settingsCloseBtn) {
    settingsCloseBtn.addEventListener("click", () => {
      settingsModal.style.display = "none";
    });
  }

  if (idOpenSettingsBtn) {
    idOpenSettingsBtn.addEventListener("click", () => {
      identityModal.style.display = "none";
      openSettingsModal();
    });
  }

  if (settingsToIdentityBtn) {
    settingsToIdentityBtn.addEventListener("click", () => {
      settingsModal.style.display = "none";
      openIdentityModal();
    });
  }

  // Fediverse (TASK-105): Identity tab <-> Settings section. Behaviour lives in fediGlue.ts.
  document.getElementById("fedi-open-settings-btn")?.addEventListener("click", () => {
    identityModal.style.display = "none";
    openSettingsModal();
    const section = document.getElementById("settings-fedi-section");
    section?.scrollIntoView({ block: "start" });
    document.getElementById("fedi-bridge-domain-input")?.focus({ preventScroll: true });
  });
  document.getElementById("settings-to-fediverse-btn")?.addEventListener("click", () => {
    settingsModal.style.display = "none";
    openIdentityModal("fediverse");
    document.getElementById("identity-tab-fediverse")?.focus();
  });

  for (const [btnId, targetRailBtnId] of [
    ["settings-to-blocklists-btn", "blocklists-open-btn"],
    ["settings-to-updates-btn", "updates-open-btn"],
    ["settings-to-guide-btn", "guide-open-btn"],
  ] as const) {
    document.getElementById(btnId)?.addEventListener("click", () => {
      settingsModal.style.display = "none";
      document.getElementById(targetRailBtnId)?.click();
    });
  }

  if (settingsSoundToggle) {
    settingsSoundToggle.checked = isSoundEnabled();
    settingsSoundToggle.addEventListener("change", () => {
      if (settingsSoundToggle.checked !== isSoundEnabled()) {
        toggleSoundEnabled();
        updateNotifsSoundBtn();
      }
    });
  }

  if (settingsShortcutsBtn) {
    settingsShortcutsBtn.addEventListener("click", () => {
      toggleShortcutsModal(true);
    });
  }

  const settingsAppVersionLabel = document.getElementById("settings-app-version-label");

  if (settingsAppVersionLabel) {
    // in the native apps the page is the site the node serves: say both, they update apart
    const app = getNativeAppVersion();
    settingsAppVersionLabel.textContent = app ? `v${app} (web v${getAppVersion()})` : `v${getAppVersion()}`;
  }

  const settingsCheckUpdateBtn = document.getElementById("settings-check-update-btn");

  if (settingsCheckUpdateBtn) {
    settingsCheckUpdateBtn.addEventListener("click", async () => {
      const textEl = document.getElementById("settings-check-update-btn-text");
      const originalText = textEl?.textContent || "Check for updates";
      if (textEl) textEl.textContent = "Checking…";
      settingsCheckUpdateBtn.setAttribute("disabled", "true");
      try {
        await checkNativeAppUpdate({
          force: true,
          onResult: async (res) => {
            if (res.unreachable) {
              if (await confirmDialog("Radica could not reach GitHub to check for a new release.\n\nOpen the releases page instead?")) openExternalUrl(GITHUB_RELEASES_PAGE, { fallbackWindowOpen: true });
            } else if (!res.hasUpdate) {
              showToast(`You are on the latest version of Radica (v${res.current ?? getAppVersion()}).`);
            }
          },
        });
      } catch {
        showToast("Unable to reach update servers. Check your connection.", "warning");
      } finally {
        if (textEl) textEl.textContent = originalText;
        settingsCheckUpdateBtn.removeAttribute("disabled");
      }
    });
  }

  idShowKeyBtn.addEventListener("click", () => {
    if (idSecretKeyDisplay.style.display === "none") {
      idSecretKeyDisplay.style.display = "block";
      idShowKeyBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("eye", { className: "icon-sm" })} <span>Hide Secret Key</span></span>`;
    } else {
      idSecretKeyDisplay.style.display = "none";
      idShowKeyBtn.innerHTML = `<span class="btn-icon-text">${renderIcon("eye", { className: "icon-sm" })} <span>Show Secret Key</span></span>`;
    }
  });

  idDownloadKeyBtn.addEventListener("click", () => {
    const sk = localIdentityKey();
    if (!sk || !S.currentIdentity) return;
    const shortName = (S.currentIdentity.personaName || S.currentIdentity.pubkey).slice(0, 8);
    const blob = new Blob(
      [`Radica Decentralized Identity Private Key (keep it secret):\n${sk}\n`],
      { type: "text/plain" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `radica-identity-${shortName}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  if (fmailCopyRecoveryBtn) {
    fmailCopyRecoveryBtn.addEventListener("click", async () => {
      if (!S.currentFmailIdentity) return;
      try {
        await navigator.clipboard.writeText(S.currentFmailIdentity.recoveryKey);
        if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Recovery Key copied! Paste it in Freenet Mail -> Restore identity.";
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      } catch {
        void promptDialog("Copy your Freenet Mail recovery key:", { defaultValue: S.currentFmailIdentity.recoveryKey, readOnly: true });
      }
    });
  }

  if (fmailDownloadBackupBtn) {
    fmailDownloadBackupBtn.addEventListener("click", () => {
      if (!S.currentFmailIdentity) return;
      downloadIdentityBackup(S.currentFmailIdentity.alias, S.currentFmailIdentity.seeds, "Radica decentralized identity");
      if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Backup JSON downloaded! Upload it in Freenet Mail -> Restore identity.";
      setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
    });
  }

  if (fmailSaveAliasBtn) {
    fmailSaveAliasBtn.addEventListener("click", () => {
      if (!S.currentIdentity) return;
      const raw = fmailAliasInput?.value?.trim() || "";
      const clean = sanitizeMailAlias(raw);
      if (!clean) {
        showToast("Please enter a valid handle (letters, numbers, dot, dash, underscore).", "error");
        return;
      }
      safeStorage.setItem(`radica_mail_alias_${S.currentIdentity.pubkey}`, clean);
      S.currentFmailIdentity = null;
      const fmail = getOrDeriveFmailIdentity();
      if (fmail) {
        if (fmailInboxVal) {
          fmailInboxVal.textContent = fmail.inboxAddress;
        }
        if (fmailContactCardVal) {
          fmailContactCardVal.textContent = fmail.contactCard;
        }
        if (fmailKeyWordsBadge) {
          fmailKeyWordsBadge.textContent = `key: ${fmail.fingerprintShort}`;
        }
        if (fmailAddressVal) {
          fmailAddressVal.textContent = `${fmail.alias}@${fmail.inboxAddress}`;
        }
        if (mailUserAddressDisplay) {
          mailUserAddressDisplay.textContent = `${fmail.alias}@${fmail.inboxAddress.substring(0, 6)}…`;
        }
      }
      renderMailList();
      showToast(`✓ Mail handle saved: @${clean}`, "info");
      if (fmailStatusMsg) {
        fmailStatusMsg.textContent = `✓ Mail handle saved: @${clean}`;
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      }
    });
  }

  const idHandleClaimBtn = document.getElementById("identity-handle-claim-btn") as HTMLButtonElement | null;

  if (idHandleClaimBtn) {
    idHandleClaimBtn.addEventListener("click", async () => {
      if (!S.currentIdentity) return;
      const input = document.getElementById("identity-handle-input") as HTMLInputElement | null;
      const status = document.getElementById("identity-handle-status");
      const val = input?.value.trim().replace(/^@+/, "") || "";
      idHandleClaimBtn.disabled = true;
      try {
        if (!val) {
          await freenet.releaseHandle(S.currentIdentity);
          if (status) status.textContent = "Handle released.";
          renderIdentityModal();
          if (sidebarHandle) sidebarHandle.textContent = `@${shortenKey(personaName(S.currentIdentity.pubkey))}`;
          showToast("Handle released.", "info");
        } else {
          const res = await freenet.claimHandle(S.currentIdentity, val);
          if (res.success) {
            const norm = normalizeHandle(val);
            if (status) status.textContent = `Registered active handle: @${norm}`;
            renderIdentityModal();
            if (sidebarHandle) sidebarHandle.textContent = `@${norm}`;
            showToast(`Handle @${norm} registered!`, "info");
          } else {
            if (status) status.textContent = res.error || "Could not claim handle.";
            showToast(res.error || "Could not claim handle", "error");
          }
        }
      } finally {
        idHandleClaimBtn.disabled = false;
      }
    });
  }

  if (fmailCopyInboxBtn) {
    fmailCopyInboxBtn.addEventListener("click", async () => {
      if (!S.currentFmailIdentity) return;
      try {
        await navigator.clipboard.writeText(S.currentFmailIdentity.inboxAddress);
        if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Native Freenet Mail inbox address copied!";
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
        showToast("✓ Copied native Freenet Mail inbox address!", "info");
      } catch {
        void promptDialog("Copy inbox address:", { defaultValue: S.currentFmailIdentity.inboxAddress, readOnly: true });
      }
    });
  }

  if (fmailInboxVal) {
    fmailInboxVal.addEventListener("click", async () => {
      if (!S.currentFmailIdentity) return;
      try {
        await navigator.clipboard.writeText(S.currentFmailIdentity.inboxAddress);
        if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Native inbox address copied!";
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
        showToast("✓ Copied native inbox address!", "info");
      } catch {
        void promptDialog("Copy inbox address:", { defaultValue: S.currentFmailIdentity.inboxAddress, readOnly: true });
      }
    });
  }

  if (fmailCopyCardBtn) {
    fmailCopyCardBtn.addEventListener("click", async () => {
      if (!S.currentFmailIdentity) return;
      try {
        await navigator.clipboard.writeText(S.currentFmailIdentity.contactCard);
        if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Contact card token copied!";
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
        showToast("✓ Copied contact card token!", "info");
      } catch {
        void promptDialog("Copy contact token:", { defaultValue: S.currentFmailIdentity.contactCard, readOnly: true });
      }
    });
  }

  if (fmailContactCardVal) {
    fmailContactCardVal.addEventListener("click", async () => {
      if (!S.currentFmailIdentity) return;
      try {
        await navigator.clipboard.writeText(S.currentFmailIdentity.contactCard);
        if (fmailStatusMsg) fmailStatusMsg.textContent = "✓ Contact card token copied!";
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
        showToast("✓ Copied contact card token!", "info");
      } catch {
        void promptDialog("Copy contact token:", { defaultValue: S.currentFmailIdentity.contactCard, readOnly: true });
      }
    });
  }

  if (fmailAddressVal) {
    fmailAddressVal.addEventListener("click", async () => {
      if (!S.currentFmailIdentity) return;
      const full = `${S.currentFmailIdentity.alias}@${S.currentFmailIdentity.inboxAddress}`;
      try {
        await navigator.clipboard.writeText(full);
        if (fmailStatusMsg) fmailStatusMsg.textContent = `✓ Mail address copied: ${full}`;
        setTimeout(() => { if (fmailStatusMsg) fmailStatusMsg.textContent = ""; }, 4000);
      } catch {
        void promptDialog("Copy mail address:", { defaultValue: full, readOnly: true });
      }
    });
  }

  idSignoutBtn.addEventListener("click", handleSignOut);

  idVisoSignoutBtn.addEventListener("click", handleSignOut);

  visoUseOfficialBtn.addEventListener("click", () => {
    visoUrlInput.value = officialViso();
  });

  visoSigninBtn.addEventListener("click", async () => {
    try {
      visoStatusMsg.textContent = "Opening Viso...";
      const targetUrl = visoUrlInput.value.trim() || officialViso();
      const connectUrl = await startSignIn(targetUrl);
      goTo(connectUrl);
    } catch (err) {
      console.error("Viso sign-in start failed:", err);
      visoStatusMsg.textContent = (err as Error).message || "Failed to start Viso sign-in.";
    }
  });

  createNewKeyBtn.addEventListener("click", async () => {
    try {
      if (
        S.currentIdentity?.type === "local" &&
        !(await confirmDialog("Generate a new identity keypair? Make sure your current key is backed up first.", { danger: true }))
      ) {
        return;
      }
      localCreateMsg.textContent = "Generating...";
      await createLocalIdentity();
      restart();
    } catch (err) {
      localCreateMsg.textContent = (err as Error).message || "Error generating identity.";
    }
  });

  importKeyBtn.addEventListener("click", async () => {
    try {
      const rawKey = importKeyInput.value.trim();
      if (!rawKey) {
        localImportMsg.textContent = "Enter a 64-character hex key or a Nostr nsec1… key.";
        return;
      }
      const { seedHex, source } = resolveLocalSeedInput(rawKey);
      if (
        S.currentIdentity?.type === "local" &&
        !(await confirmDialog("Replace your current local identity with this imported key? Make sure your current key is backed up first.", { danger: true }))
      ) {
        return;
      }
      importKeyInput.value = "";
      localImportMsg.textContent = source === "nostr" ? "Deriving isolated Radica key from Nostr nsec..." : "Importing...";
      await createLocalIdentity(seedHex);
      restart();
    } catch (err) {
      localImportMsg.textContent = (err as Error).message || "Invalid key format.";
    }
  });

  // Copy public key to clipboard when clicking on identity pubkey box
  identityPubkeyVal.addEventListener("click", () => {
    if (S.currentIdentity) {
      navigator.clipboard.writeText(S.currentIdentity.pubkey);
      showToast("Public key copied to clipboard!", "info");
    }
  });
}

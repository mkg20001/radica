// Radica Mail client glue (folders, reader, composer, contacts, tokens modal). Moved out of main.ts (TASK-048);
// initMailGlue runs where the block was. The derived mail keys stay in main.ts: reached only through deps.
import { nodeOrigin } from "./caption.ts";
import { downloadIdentityBackup, FREENET_MAIL_CONTAINER_KEY, type FreenetMailIdentity } from "./freenetMail.ts";
import { confirmDialog, promptDialog, showToast } from "./dialogs.ts";
import { loadMailStore, filterMailMessages, getUnreadMailCount, sendMailMessage, saveDraftMessage, deleteMailMessage, setMailReadStatus, formatMailDate, normalizeMailAddress, buildReplyDraft, loadMailContacts, contactNameFor, saveMailContact, deleteMailContact, parseFmailContactInput, getRecipientSuggestions, syncFreenetMailInbox, mailSenderKey, blockedMailSenders, blockMailSender, unblockMailSender, type MailMessage, type MailFolder } from "./mailClient.ts";
import { publishMailItem, publishMailTombstone, type MailSyncKind } from "./mailSync.ts";
import { escapeHtml } from "./html.ts";
import { freenet } from "./freenet";
import { durable } from "./durable.ts";
import { renderIcon } from "./icons";
import { safeStorage } from "./storage";
import type { UserIdentity } from "./types.ts";
import { playPopSound } from "./sound.ts";

/** main.ts state the block reads: live getters, the variables stay in main.ts. */
export interface MailGlueState {
  readonly currentIdentity: UserIdentity | null;
  readonly currentFmailIdentity: FreenetMailIdentity | null;
}

/** What the block needs from main.ts. */
export interface MailGlueDeps {
  state: MailGlueState;
  isMessengerMode(): boolean;
  requireIdentity(action?: string): boolean;
  pushBackStep(step: "page" | "thread" | "drawer" | "reels"): void;
  updateNotificationsBadge(): Promise<void>;
  getOrDeriveFmailIdentity(): FreenetMailIdentity | null;
  mailModal: HTMLElement;
  mailBodyContainer: HTMLElement | null;
  mailReadView: HTMLElement | null;
  mailComposeView: HTMLElement | null;
  mailEmptyView: HTMLElement | null;
  mailContactsView: HTMLElement | null;
  mailUserAddressDisplay: HTMLElement | null;
}

let S: MailGlueState;
let isMessengerMode: MailGlueDeps["isMessengerMode"];
let requireIdentity: MailGlueDeps["requireIdentity"];
let pushBackStep: MailGlueDeps["pushBackStep"];
let updateNotificationsBadge: MailGlueDeps["updateNotificationsBadge"];
let getOrDeriveFmailIdentity: MailGlueDeps["getOrDeriveFmailIdentity"];
let mailModal: HTMLElement;
let mailBodyContainer: HTMLElement | null;
let mailReadView: HTMLElement | null;
let mailComposeView: HTMLElement | null;
let mailEmptyView: HTMLElement | null;
let mailContactsView: HTMLElement | null;
let mailUserAddressDisplay: HTMLElement | null;

// Elements only this block uses that its functions read (looked up in initMailGlue). Some are typed non-null:
// as main.ts consts, TS narrowed them inside closures under their `if (el)` guards; the runtime null checks are unchanged.

let mailBadge: HTMLElement | null;
let mailUserAddressChip: HTMLElement | null;
let mailCompanionLink: HTMLAnchorElement | null;
let mailTokensModal: HTMLElement;
let modalFmailInboxInput: HTMLInputElement | null;
let modalFmailCardTextarea: HTMLTextAreaElement | null;
let modalFmailKeyShort: HTMLElement | null;
let modalFmailFpFull: HTMLElement | null;
let mailFolderInboxBtn: HTMLButtonElement | null;
let mailFolderSentBtn: HTMLButtonElement | null;
let mailFolderDraftsBtn: HTMLButtonElement | null;
let mailFolderContactsBtn: HTMLButtonElement | null;
let mailInboxBadge: HTMLElement | null;
let mailSentBadge: HTMLElement | null;
let mailDraftsBadge: HTMLElement | null;
let mailContactsBadge: HTMLElement | null;
let mailSearchInput: HTMLInputElement;
let mailList: HTMLElement | null;
let mailContactsList: HTMLElement;
let mailReadSubject: HTMLElement | null;
let mailReadFrom: HTMLElement | null;
let mailAddContactBtn: HTMLButtonElement;
let mailReadTo: HTMLElement | null;
let mailReadTime: HTMLElement | null;
let mailReadBody: HTMLElement | null;
let mailToggleReadLabel: HTMLElement | null;
let mailComposeTitle: HTMLElement | null;
let mailToInput: HTMLInputElement;
let mailToSuggestions: HTMLElement;
let mailSubjectInput: HTMLInputElement | null;
let mailContentInput: HTMLTextAreaElement | null;
let mailComposeStatus: HTMLElement | null;
let mailContactModal: HTMLElement;
let mailContactNameInput: HTMLInputElement | null;
let editingContactAddr = ""; // set while the contact modal edits an existing contact (TASK-058)
let mailContactAddrInput: HTMLInputElement | null;

let activeMailFolder: MailFolder = "inbox";
let activeMailId: string | null = null;
let activeReplyToId: string | null = null;
let activeDraftId: string | null = null;

/** New mail arrives by subscription to the persona's own inbox (Freenet Mail delivers by updating it), not on Refresh. */
function watchOwnInbox(fmail: FreenetMailIdentity): void {
  const me = S.currentIdentity!.pubkey;
  freenet.watchMailInbox(fmail.inboxAddress, () => {
    if (S.currentIdentity?.pubkey !== me) return; // signed out or switched persona since
    void syncFreenetMailInbox(me, fmail, freenet).then((r) => {
      if (r.newCount <= 0 && !r.foldersChanged) return;
      updateMailBadges();
      void updateNotificationsBadge();
      if (mailModal.style.display !== "none") renderMailList();
    }, () => {});
  });
}

let prevMailUnread = -1;

/** Publish a mutation to the mail sync log so other devices of this identity get it; offline retries live in logStore. */
function syncMailItem(kind: "drafts" | "contacts", item: Parameters<typeof publishMailItem>[3]): void {
  const fmail = getOrDeriveFmailIdentity();
  if (fmail) void publishMailItem(freenet, fmail, kind, item).catch(() => {});
}
function syncMailDelete(kind: MailSyncKind, id: string): void {
  const fmail = getOrDeriveFmailIdentity();
  if (fmail) void publishMailTombstone(freenet, fmail, kind, id).catch(() => {});
}
/** deleteMailMessage + a tombstone of the message's folder. */
function deleteMailAndSync(pubkey: string, id: string): void {
  const folder = loadMailStore(pubkey).messages.find((m) => m.id === id)?.folder;
  if (deleteMailMessage(pubkey, id) && folder && folder !== "contacts") syncMailDelete(folder, id);
}
function deleteContactAndSync(pubkey: string, addr: string): void {
  deleteMailContact(pubkey, addr);
  syncMailDelete("contacts", addr);
}

export function updateMailBadges() {
  if (!S.currentIdentity || isMessengerMode()) return;
  const fmail = getOrDeriveFmailIdentity();
  if (fmail) watchOwnInbox(fmail);
  const store = loadMailStore(S.currentIdentity.pubkey, fmail);
  const unreadCount = getUnreadMailCount(store.messages);
  const sentCount = store.messages.filter((m) => m.folder === "sent").length;
  const draftsCount = store.messages.filter((m) => m.folder === "drafts").length;
  const contactsCount = loadMailContacts(S.currentIdentity.pubkey).length;

  if (mailBadge) {
    mailBadge.textContent = String(unreadCount);
    mailBadge.style.display = unreadCount > 0 ? "inline-block" : "none";
  }
  if (mailInboxBadge) {
    mailInboxBadge.textContent = String(unreadCount);
    mailInboxBadge.style.display = unreadCount > 0 ? "inline-block" : "none";
  }
  if (mailSentBadge) {
    mailSentBadge.textContent = String(sentCount);
    mailSentBadge.style.display = sentCount > 0 ? "inline-block" : "none";
  }
  if (mailDraftsBadge) {
    mailDraftsBadge.textContent = String(draftsCount);
    mailDraftsBadge.style.display = draftsCount > 0 ? "inline-block" : "none";
  }
  if (mailContactsBadge) {
    mailContactsBadge.textContent = String(contactsCount);
    mailContactsBadge.style.display = contactsCount > 0 ? "inline-block" : "none";
  }
  if (prevMailUnread !== -1 && unreadCount > prevMailUnread) {
    playPopSound();
  }
  prevMailUnread = unreadCount;
}

function formatMailContent(content: string): string {
  if (!content) return "";
  const lines = escapeHtml(content).split("\n");
  const result: string[] = [];
  let inQuote = false;
  let quoteLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("&gt; ") || line === "&gt;") {
      inQuote = true;
      quoteLines.push(line.replace(/^&gt;\s?/, ""));
    } else {
      if (inQuote) {
        result.push(`<blockquote>${quoteLines.join("<br/>")}</blockquote>`);
        quoteLines = [];
        inQuote = false;
      }
      result.push(line);
    }
  }
  if (inQuote) {
    result.push(`<blockquote>${quoteLines.join("<br/>")}</blockquote>`);
  }
  return result.join("<br/>");
}

export function renderMailList() {
  if (!S.currentIdentity || !mailList) return;
  const fmail = getOrDeriveFmailIdentity();
  const store = loadMailStore(S.currentIdentity.pubkey, fmail);
  const query = mailSearchInput?.value || "";
  const filtered = filterMailMessages(store.messages, activeMailFolder, query);

  if (mailUserAddressDisplay && fmail) {
    mailUserAddressDisplay.textContent = `${fmail.alias}@${fmail.inboxAddress.substring(0, 6)}…`;
    mailUserAddressChip?.setAttribute("title", `Freenet Mail: ${fmail.alias}@${fmail.inboxAddress}\nClick to view Tokens & Keys`);
  }
  if (mailCompanionLink) {
    mailCompanionLink.href = `${nodeOrigin()}/v1/contract/web/${FREENET_MAIL_CONTAINER_KEY}/#/`;
  }

  [mailFolderInboxBtn, mailFolderSentBtn, mailFolderDraftsBtn, mailFolderContactsBtn].forEach((btn) => {
    if (btn) {
      btn.classList.toggle("active", btn.dataset.folder === activeMailFolder);
    }
  });

  updateMailBadges();

  if (filtered.length === 0) {
    mailList.innerHTML = `
      <div style="padding: 28px 16px; text-align: center; color: var(--text-muted); font-size: 0.88rem;">
        No messages in ${activeMailFolder}.
      </div>
    `;
    return;
  }

  const contacts = loadMailContacts(S.currentIdentity.pubkey);
  mailList.innerHTML = filtered
    .map((m) => {
      const isUnread = !m.read && m.folder === "inbox";
      const isActive = m.id === activeMailId;
      let peer = "";
      if (m.folder === "sent") {
        const toClean = contactNameFor(m.to, contacts) || (m.to.includes("<") ? m.to.split("<")[0].trim() : m.to);
        peer = `To: ${escapeHtml(toClean)}`;
      } else {
        const fromClean = contactNameFor(m.fromAddress || m.from, contacts) || (m.from.includes("<") ? m.from.split("<")[0].trim() : (m.from || m.fromAddress));
        peer = escapeHtml(fromClean);
      }
      const timeStr = formatMailDate(m.timestamp);
      const snippet = escapeHtml(m.content.slice(0, 70));

      return `
        <div class="mail-item-card ${isUnread ? "unread" : ""} ${isActive ? "active" : ""}" data-id="${escapeHtml(m.id)}">
          <div class="mail-item-header">
            <span class="mail-item-from">
              ${isUnread ? `<span class="mail-unread-dot"></span>` : ""}
              <span>${peer}</span>
            </span>
            <span class="mail-item-time">${timeStr}</span>
          </div>
          <div class="mail-item-subject">${escapeHtml(m.subject || "(No subject)")}</div>
          <div class="mail-item-snippet">${snippet}</div>
        </div>
      `;
    })
    .join("");

  mailList.querySelectorAll<HTMLElement>(".mail-item-card").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.dataset.id;
      if (!id) return;
      const target = store.messages.find((m) => m.id === id);
      if (target) {
        if (target.folder === "drafts") {
          openMailComposer({
            to: target.to,
            subject: target.subject,
            content: target.content,
            draftId: target.id,
          });
        } else {
          selectMail(target);
        }
      }
    });
  });
}

export function selectMail(m: MailMessage) {
  if (!S.currentIdentity) return;
  activeMailId = m.id;
  activeReplyToId = null;
  activeDraftId = null;

  if (!m.read) {
    setMailReadStatus(S.currentIdentity.pubkey, m.id, true);
    m.read = true;
    updateMailBadges();
  }
  freenet.markNotificationsReadWhere(S.currentIdentity, (n) => n.linkMailId === m.id);
  void updateNotificationsBadge();

  if (mailReadView) mailReadView.style.display = "flex";
  if (mailComposeView) mailComposeView.style.display = "none";
  if (mailEmptyView) mailEmptyView.style.display = "none";
  if (mailBodyContainer) mailBodyContainer.classList.add("in-detail");
  if (window.innerWidth <= 768 && history.state?.radica !== "page") {
    pushBackStep("page");
  }

  if (mailReadSubject) mailReadSubject.textContent = m.subject || "(No subject)";
  const contacts = loadMailContacts(S.currentIdentity!.pubkey);
  const withName = (raw: string) => {
    const name = contactNameFor(raw, contacts);
    return name ? `${name} <${normalizeMailAddress(raw)}>` : raw;
  };
  if (mailReadFrom) mailReadFrom.textContent = withName(m.fromAddress || m.from);
  if (mailReadTo) mailReadTo.textContent = withName(m.to);
  if (mailReadTime) mailReadTime.textContent = new Date(m.timestamp).toLocaleString();
  if (mailReadBody) {
    mailReadBody.innerHTML = formatMailContent(m.content);
  }
  if (mailToggleReadLabel) {
    mailToggleReadLabel.textContent = m.read ? "Mark Unread" : "Mark Read";
  }

  // Handle "Save to Contacts"
  if (mailAddContactBtn && S.currentIdentity) {
    const rawAddr = normalizeMailAddress(m.fromAddress || m.from);
    const contacts = loadMailContacts(S.currentIdentity.pubkey);
    const isSaved = contacts.some((c) => c.address.toLowerCase() === rawAddr.toLowerCase());
    const isSelfOrSystem =
      rawAddr.endsWith("@official") ||
      rawAddr.startsWith("welcome@") ||
      (S.currentFmailIdentity &&
        (rawAddr === `${S.currentFmailIdentity.alias}@${S.currentFmailIdentity.address}` ||
          rawAddr === S.currentFmailIdentity.address));

    mailAddContactBtn.style.display = !isSaved && !isSelfOrSystem && rawAddr.includes("@") ? "inline-block" : "none";
    mailAddContactBtn.onclick = () => {
      if (!S.currentIdentity) return;
      const aliasName = m.from.includes("<") ? m.from.split("<")[0].trim() : rawAddr.split("@")[0];
      const saved = saveMailContact(S.currentIdentity.pubkey, {
        name: aliasName || "Contact",
        address: rawAddr,
      });
      syncMailItem("contacts", saved);
      safeStorage.flush();
      void durable.flush();
      mailAddContactBtn.style.display = "none";
      showToast(`✓ Saved "${saved.name}" to Mail Contacts!`, "info");
    };
  }

  mailList?.querySelectorAll(".mail-item-card").forEach((el) => {
    el.classList.toggle("active", (el as HTMLElement).dataset.id === m.id);
    if ((el as HTMLElement).dataset.id === m.id) {
      el.classList.remove("unread");
      el.querySelector(".mail-unread-dot")?.remove();
    }
  });
}

function openMailComposer(opts: { to?: string; subject?: string; content?: string; replyToId?: string; draftId?: string } = {}) {
  activeMailId = null;
  activeReplyToId = opts.replyToId || null;
  activeDraftId = opts.draftId || null;

  if (mailReadView) mailReadView.style.display = "none";
  if (mailComposeView) mailComposeView.style.display = "flex";
  if (mailEmptyView) mailEmptyView.style.display = "none";
  if (mailBodyContainer) mailBodyContainer.classList.add("in-detail");
  if (mailToSuggestions) mailToSuggestions.style.display = "none";
  if (window.innerWidth <= 768 && history.state?.radica !== "page") {
    pushBackStep("page");
  }

  if (mailComposeTitle) {
    mailComposeTitle.textContent = opts.replyToId ? "Reply" : (opts.draftId ? "Edit Draft" : "New Message");
  }
  if (mailToInput) mailToInput.value = opts.to || "";
  if (mailSubjectInput) mailSubjectInput.value = opts.subject || "";
  if (mailContentInput) mailContentInput.value = opts.content || "";
  if (mailComposeStatus) mailComposeStatus.textContent = "";

  if (!opts.to && mailToInput) {
    mailToInput.focus();
  } else if (mailContentInput) {
    mailContentInput.focus();
  }
}

function renderMailToSuggestions(filter = "") {
  if (!mailToSuggestions || !S.currentIdentity) return;
  const fmail = getOrDeriveFmailIdentity();
  const contacts = loadMailContacts(S.currentIdentity.pubkey);
  const suggestions = getRecipientSuggestions(filter, fmail, contacts, freenet.knownPeers);
  const filterTrimmed = filter.trim();

  if (suggestions.length === 0 && !filterTrimmed) {
    mailToSuggestions.style.display = "none";
    mailToSuggestions.innerHTML = "";
    return;
  }

  const itemsHtml = suggestions
    .map(
      (s) => `
        <div class="mail-suggestion-item" data-address="${escapeHtml(s.address)}" data-name="${escapeHtml(s.displayName)}">
          <div class="mail-suggestion-info">
            <span class="mail-suggestion-name">
              <span>${escapeHtml(s.displayName)}</span>
              ${s.handle ? `<small style="color: var(--text-muted); font-size: 0.76rem;">${escapeHtml(s.handle)}</small>` : ""}
            </span>
            <span class="mail-suggestion-addr">${escapeHtml(s.address)}</span>
          </div>
          <span class="mail-suggestion-tag">${s.source === "self" ? "You" : s.source === "contact" ? "Contact" : "Radica Peer"}</span>
          ${s.source === "contact" ? `<button type="button" class="mail-suggestion-del-btn" data-del-addr="${escapeHtml(s.address)}" title="Remove contact">✕</button>` : ""}
        </div>
      `
    )
    .join("");

  const addOptionHtml = `
    <div class="mail-suggestion-item mail-suggestion-add-contact" style="border-top: 1px dashed var(--border); color: var(--primary); font-weight: 500; cursor: pointer;">
      <div class="mail-suggestion-info">
        <span class="mail-suggestion-name">➕ Add "${escapeHtml(filterTrimmed || "new contact")}"</span>
        <span class="mail-suggestion-addr">Import via token or address</span>
      </div>
    </div>
  `;

  mailToSuggestions.innerHTML = itemsHtml + addOptionHtml;
  mailToSuggestions.style.display = "block";

  mailToSuggestions.querySelectorAll<HTMLElement>(".mail-suggestion-item:not(.mail-suggestion-add-contact)").forEach((item) => {
    item.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement).closest(".mail-suggestion-del-btn")) return;
      e.preventDefault();
      const addr = item.dataset.address;
      const name = item.dataset.name;
      if (addr && mailToInput) {
        mailToInput.value = name && !name.includes("(") ? `${name} <${addr}>` : addr;
        mailToSuggestions.style.display = "none";
        mailSubjectInput?.focus();
      }
    });
  });

  mailToSuggestions.querySelectorAll<HTMLButtonElement>(".mail-suggestion-del-btn").forEach((btn) => {
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const addr = btn.dataset.delAddr;
      if (!addr || !S.currentIdentity) return;
      deleteContactAndSync(S.currentIdentity.pubkey, addr);
      updateMailBadges();
      renderMailToSuggestions(mailToInput?.value || "");
      if (activeMailFolder === "contacts") renderMailContacts();
      showToast("Contact removed.", "info");
    });
  });

  const addBtn = mailToSuggestions.querySelector<HTMLElement>(".mail-suggestion-add-contact");
  if (addBtn) {
    addBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      mailToSuggestions.style.display = "none";
      openMailContactModal(filterTrimmed);
    });
  }
}

export function openMailModal() {
  if (!requireIdentity("use Freenet Mail") || !S.currentIdentity) return;
  mailModal.style.display = "flex";
  renderMailList();
  // fetch new mail, and publish this persona's inbox if the network has none (others cannot add or mail it before)
  const fmail = getOrDeriveFmailIdentity();
  if (fmail)
    void syncFreenetMailInbox(S.currentIdentity.pubkey, fmail, freenet).then((r) => {
      if (r.newCount > 0 || r.foldersChanged) {
        renderMailList();
        updateMailBadges();
      }
    }, () => {});
  if (mailReadView) mailReadView.style.display = "none";
  if (mailComposeView) mailComposeView.style.display = "none";
  if (mailEmptyView) mailEmptyView.style.display = "flex";
  mailBodyContainer?.classList.remove("in-detail");
}

function renderMailContacts() {
  if (!S.currentIdentity || !mailContactsList) return;
  const contacts = loadMailContacts(S.currentIdentity.pubkey);
  const query = (mailSearchInput?.value || "").trim().toLowerCase();
  const filtered = query
    ? contacts.filter((c) => c.name.toLowerCase().includes(query) || c.address.toLowerCase().includes(query))
    : contacts;

  updateMailBadges();

  // senders blocked in Radica Mail, with the way back: their mail returns on the next sync
  const blockedIds = blockedMailSenders(S.currentIdentity.pubkey);
  const blockedHtml = blockedIds.length
    ? `<div class="mail-blocked-section" style="padding: 12px 16px; border-top: 1px solid var(--border);">
        <div style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 6px;">🚫 Blocked senders (${blockedIds.length})</div>
        ${blockedIds
          .map(
            (id) => `<div class="mail-contact-card">
          <div class="mail-contact-left"><div class="mail-contact-info"><span class="mail-contact-addr" title="${escapeHtml(id)}">${escapeHtml(id)}</span></div></div>
          <div class="mail-contact-actions"><button type="button" class="btn-secondary btn-sm mail-unblock-btn" data-id="${escapeHtml(id)}">Unblock</button></div>
        </div>`,
          )
          .join("")}
      </div>`
    : "";
  const bindUnblock = () =>
    mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-unblock-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!S.currentIdentity) return;
        unblockMailSender(S.currentIdentity.pubkey, btn.dataset.id || "");
        const fmail = getOrDeriveFmailIdentity();
        if (fmail) await syncFreenetMailInbox(S.currentIdentity.pubkey, fmail, freenet).catch(() => {}); // their mail is still in the inbox contract
        updateMailBadges();
        void updateNotificationsBadge();
        showToast("Sender unblocked.", "info");
        renderMailContacts();
      });
    });

  if (filtered.length === 0) {
    mailContactsList.innerHTML = `
      <div style="padding: 32px 16px; text-align: center; color: var(--text-muted); font-size: 0.88rem;">
        ${query ? "No contacts match your search." : "No saved contacts yet. Click ➕ Add Contact to import a Freenet Mail address or token."}
      </div>
    ${blockedHtml}`;
    bindUnblock();
    return;
  }

  mailContactsList.innerHTML = filtered
    .map((c) => {
      const initial = escapeHtml((c.name || c.address || "?").charAt(0).toUpperCase());
      return `
        <div class="mail-contact-card" data-address="${escapeHtml(c.address)}">
          <div class="mail-contact-left">
            <div class="mail-contact-avatar">${initial}</div>
            <div class="mail-contact-info">
              <span class="mail-contact-name">${escapeHtml(c.name)}</span>
              <span class="mail-contact-addr" title="${escapeHtml(c.address)}">${escapeHtml(c.address)}</span>
            </div>
          </div>
          <div class="mail-contact-actions">
            <button type="button" class="btn-secondary btn-sm mail-contact-send-btn" data-name="${escapeHtml(c.name)}" data-addr="${escapeHtml(c.address)}" title="Send Mail" aria-label="Send Mail"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="icon-xs" aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg></button>
            <button type="button" class="btn-secondary btn-sm mail-contact-edit-btn" data-name="${escapeHtml(c.name)}" data-addr="${escapeHtml(c.address)}" title="Edit Contact" aria-label="Edit Contact">${renderIcon("edit", { className: "icon-xs" })}</button>
            <button type="button" class="btn-secondary btn-sm mail-contact-copy-btn" data-addr="${escapeHtml(c.address)}" title="Copy Address" aria-label="Copy Address">${renderIcon("copy", { className: "icon-xs" })}</button>
            <button type="button" class="btn-secondary btn-sm mail-contact-del-btn" data-addr="${escapeHtml(c.address)}" title="Delete Contact" aria-label="Delete Contact">${renderIcon("trash2", { className: "icon-xs" })}</button>
          </div>
        </div>
      `;
    })
    .join("") + blockedHtml;
  bindUnblock();

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-send-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.dataset.name || "";
      const addr = btn.dataset.addr || "";
      if (mailContactsView) mailContactsView.style.display = "none";
      openMailComposer({ to: name ? `${name} <${addr}>` : addr });
    });
  });

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => openMailContactModal(btn.dataset.addr || "", btn.dataset.name || ""));
  });

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const addr = btn.dataset.addr || "";
      if (!addr) return;
      try {
        await navigator.clipboard.writeText(addr);
        showToast("✓ Contact address copied!", "info");
      } catch {
        showToast("Could not copy address.", "error");
      }
    });
  });

  mailContactsList.querySelectorAll<HTMLButtonElement>(".mail-contact-del-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const addr = btn.dataset.addr || "";
      if (!addr || !S.currentIdentity) return;
      deleteContactAndSync(S.currentIdentity.pubkey, addr);
      renderMailContacts();
      showToast("Contact removed.", "info");
    });
  });
}

/** Add a contact, or with `editName` edit the saved contact at `prefill` (its address stays fixed). */
function openMailContactModal(prefill = "", editName?: string) {
  if (!mailContactModal) return;
  editingContactAddr = editName !== undefined ? prefill : "";
  const title = document.getElementById("mail-contact-modal-title");
  if (title) title.textContent = editingContactAddr ? "Edit Contact" : "Add / Import Freenet Mail Contact";
  if (mailContactAddrInput) mailContactAddrInput.readOnly = !!editingContactAddr;
  if (mailContactNameInput) mailContactNameInput.value = "";
  if (mailContactAddrInput) mailContactAddrInput.value = prefill;
  if (editingContactAddr) {
    if (mailContactNameInput) mailContactNameInput.value = editName || "";
  } else if (prefill && prefill.includes("@")) {
    const parts = prefill.split("@");
    if (mailContactNameInput) mailContactNameInput.value = parts[0];
  }
  mailContactModal.style.display = "flex";
  (mailContactAddrInput?.value ? mailContactNameInput : (mailContactAddrInput || mailContactNameInput))?.focus();
}

function openMailTokensModal() {
  const fmail = getOrDeriveFmailIdentity();
  if (!fmail || !mailTokensModal) return;

  if (modalFmailInboxInput) {
    modalFmailInboxInput.value = fmail.inboxAddress;
  }
  if (modalFmailCardTextarea) {
    modalFmailCardTextarea.value = fmail.contactCard;
  }
  if (modalFmailKeyShort) {
    modalFmailKeyShort.textContent = fmail.fingerprintShort;
  }
  if (modalFmailFpFull) {
    modalFmailFpFull.textContent = fmail.fingerprintFull;
  }

  mailTokensModal.style.display = "flex";
}

export function initMailGlue(deps: MailGlueDeps) {
  S = deps.state;
  ({ isMessengerMode, requireIdentity, pushBackStep, updateNotificationsBadge, getOrDeriveFmailIdentity, mailModal, mailBodyContainer, mailReadView, mailComposeView, mailEmptyView, mailContactsView, mailUserAddressDisplay } = deps);

  const openMailBtn = document.getElementById("open-mail-btn") as HTMLButtonElement | null;
  mailBadge = document.getElementById("mail-badge") as HTMLElement | null;
  mailUserAddressChip = document.getElementById("mail-user-address-chip") as HTMLElement | null;
  const mailTokensBtn = document.getElementById("mail-tokens-btn") as HTMLButtonElement | null;
  const mailNewBtn = document.getElementById("mail-new-btn") as HTMLButtonElement | null;
  const mailRefreshBtn = document.getElementById("mail-refresh-btn") as HTMLButtonElement | null;
  mailCompanionLink = document.getElementById("mail-companion-link") as HTMLAnchorElement | null;
  const mailCloseBtn = document.getElementById("mail-close-btn") as HTMLButtonElement | null;
  mailTokensModal = document.getElementById("mail-tokens-modal") as HTMLElement;
  const mailTokensModalCloseBtn = document.getElementById("mail-tokens-modal-close-btn") as HTMLButtonElement | null;
  modalFmailInboxInput = document.getElementById("modal-fmail-inbox-input") as HTMLInputElement | null;
  const modalCopyInboxBtn = document.getElementById("modal-copy-inbox-btn") as HTMLButtonElement | null;
  modalFmailCardTextarea = document.getElementById("modal-fmail-card-textarea") as HTMLTextAreaElement | null;
  const modalCopyCardBtn = document.getElementById("modal-copy-card-btn") as HTMLButtonElement | null;
  modalFmailKeyShort = document.getElementById("modal-fmail-key-short") as HTMLElement | null;
  modalFmailFpFull = document.getElementById("modal-fmail-fp-full") as HTMLElement | null;
  const modalCopyFpBtn = document.getElementById("modal-copy-fp-btn") as HTMLButtonElement | null;
  const modalFmailCopyRecoveryBtn = document.getElementById("modal-fmail-copy-recovery-btn") as HTMLButtonElement | null;
  const modalFmailBackupBtn = document.getElementById("modal-fmail-backup-btn") as HTMLButtonElement | null;
  const modalFmailDoneBtn = document.getElementById("modal-fmail-done-btn") as HTMLButtonElement | null;
  mailFolderInboxBtn = document.getElementById("mail-folder-inbox-btn") as HTMLButtonElement | null;
  mailFolderSentBtn = document.getElementById("mail-folder-sent-btn") as HTMLButtonElement | null;
  mailFolderDraftsBtn = document.getElementById("mail-folder-drafts-btn") as HTMLButtonElement | null;
  mailFolderContactsBtn = document.getElementById("mail-folder-contacts-btn") as HTMLButtonElement | null;
  mailInboxBadge = document.getElementById("mail-inbox-badge") as HTMLElement | null;
  mailSentBadge = document.getElementById("mail-sent-badge") as HTMLElement | null;
  mailDraftsBadge = document.getElementById("mail-drafts-badge") as HTMLElement | null;
  mailContactsBadge = document.getElementById("mail-contacts-badge") as HTMLElement | null;
  mailSearchInput = document.getElementById("mail-search-input") as HTMLInputElement;
  const mailSearchClearBtn = document.getElementById("mail-search-clear-btn") as HTMLButtonElement | null;
  mailList = document.getElementById("mail-list") as HTMLElement | null;
  mailContactsList = document.getElementById("mail-contacts-list") as HTMLElement;
  const mailContactsAddBtn = document.getElementById("mail-contacts-add-btn") as HTMLButtonElement | null;
  const mailContactsMobileBackBtn = document.getElementById("mail-contacts-mobile-back-btn") as HTMLButtonElement | null;
  mailReadSubject = document.getElementById("mail-read-subject") as HTMLElement | null;
  mailReadFrom = document.getElementById("mail-read-from") as HTMLElement | null;
  mailAddContactBtn = document.getElementById("mail-add-contact-btn") as HTMLButtonElement;
  mailReadTo = document.getElementById("mail-read-to") as HTMLElement | null;
  mailReadTime = document.getElementById("mail-read-time") as HTMLElement | null;
  mailReadBody = document.getElementById("mail-read-body") as HTMLElement | null;
  const mailReplyBtn = document.getElementById("mail-reply-btn") as HTMLButtonElement | null;
  const mailToggleReadBtn = document.getElementById("mail-toggle-read-btn") as HTMLButtonElement | null;
  mailToggleReadLabel = document.getElementById("mail-toggle-read-label") as HTMLElement | null;
  const mailDeleteBtn = document.getElementById("mail-delete-btn") as HTMLButtonElement | null;
  const mailMobileBackBtn = document.getElementById("mail-mobile-back-btn") as HTMLButtonElement | null;
  const mailComposeMobileBackBtn = document.getElementById("mail-compose-mobile-back-btn") as HTMLButtonElement | null;
  mailComposeTitle = document.getElementById("mail-compose-title") as HTMLElement | null;
  mailToInput = document.getElementById("mail-to-input") as HTMLInputElement;
  const mailImportContactBtn = document.getElementById("mail-import-contact-btn") as HTMLButtonElement | null;
  const mailContactsToggleBtn = document.getElementById("mail-contacts-toggle-btn") as HTMLButtonElement | null;
  mailToSuggestions = document.getElementById("mail-to-suggestions") as HTMLElement;
  mailSubjectInput = document.getElementById("mail-subject-input") as HTMLInputElement | null;
  mailContentInput = document.getElementById("mail-content-input") as HTMLTextAreaElement | null;
  const mailSendBtn = document.getElementById("mail-send-btn") as HTMLButtonElement | null;
  const mailSaveDraftBtn = document.getElementById("mail-save-draft-btn") as HTMLButtonElement | null;
  const mailCancelComposeBtn = document.getElementById("mail-cancel-compose-btn") as HTMLButtonElement | null;
  mailComposeStatus = document.getElementById("mail-compose-status") as HTMLElement | null;
  const mailEmptyComposeBtn = document.getElementById("mail-empty-compose-btn") as HTMLButtonElement | null;
  mailContactModal = document.getElementById("mail-contact-modal") as HTMLElement;
  const mailContactModalCloseBtn = document.getElementById("mail-contact-modal-close-btn") as HTMLButtonElement | null;
  const mailContactModalCancelBtn = document.getElementById("mail-contact-modal-cancel-btn") as HTMLButtonElement | null;
  const mailContactModalSaveBtn = document.getElementById("mail-contact-modal-save-btn") as HTMLButtonElement | null;
  mailContactNameInput = document.getElementById("mail-contact-name-input") as HTMLInputElement | null;
  mailContactAddrInput = document.getElementById("mail-contact-addr-input") as HTMLInputElement | null;

  if (openMailBtn) {
    openMailBtn.addEventListener("click", openMailModal);
  }

  if (mailCloseBtn) {
    mailCloseBtn.addEventListener("click", () => {
      mailModal.style.display = "none";
    });
  }

  if (mailNewBtn) {
    mailNewBtn.addEventListener("click", () => openMailComposer());
  }

  if (mailEmptyComposeBtn) {
    mailEmptyComposeBtn.addEventListener("click", () => openMailComposer());
  }

  if (mailRefreshBtn) {
    mailRefreshBtn.addEventListener("click", async () => {
      if (S.currentIdentity) {
        const fmail = getOrDeriveFmailIdentity();
        if (fmail) {
          showToast("Checking Freenet network for mail...", "info");
          const syncRes = await syncFreenetMailInbox(S.currentIdentity.pubkey, fmail, freenet);
          if (syncRes.newCount > 0) {
            showToast(`✓ Received ${syncRes.newCount} new email(s) from network!`, "info");
            updateMailBadges();
            void updateNotificationsBadge();
          } else if (syncRes.error) {
            showToast(syncRes.error, "warning");
          } else {
            showToast("✓ Mailbox refreshed", "info");
          }
          if (syncRes.foldersChanged) updateMailBadges();
        }
      }
      renderMailList();
    });
  }

  if (mailFolderInboxBtn) {
    mailFolderInboxBtn.addEventListener("click", () => {
      activeMailFolder = "inbox";
      renderMailList();
      if (mailContactsView) mailContactsView.style.display = "none";
      if (mailReadView) mailReadView.style.display = "none";
      if (mailComposeView) mailComposeView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
      mailBodyContainer?.classList.remove("in-detail");
    });
  }

  if (mailFolderSentBtn) {
    mailFolderSentBtn.addEventListener("click", () => {
      activeMailFolder = "sent";
      renderMailList();
      if (mailContactsView) mailContactsView.style.display = "none";
      if (mailReadView) mailReadView.style.display = "none";
      if (mailComposeView) mailComposeView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
      mailBodyContainer?.classList.remove("in-detail");
    });
  }

  if (mailFolderDraftsBtn) {
    mailFolderDraftsBtn.addEventListener("click", () => {
      activeMailFolder = "drafts";
      renderMailList();
      if (mailContactsView) mailContactsView.style.display = "none";
      if (mailReadView) mailReadView.style.display = "none";
      if (mailComposeView) mailComposeView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
      mailBodyContainer?.classList.remove("in-detail");
    });
  }

  if (mailFolderContactsBtn) {
    mailFolderContactsBtn.addEventListener("click", () => {
      activeMailFolder = "contacts";
      [mailFolderInboxBtn, mailFolderSentBtn, mailFolderDraftsBtn, mailFolderContactsBtn].forEach((btn) => {
        if (btn) btn.classList.toggle("active", btn === mailFolderContactsBtn);
      });
      renderMailContacts();
      if (mailReadView) mailReadView.style.display = "none";
      if (mailComposeView) mailComposeView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "none";
      if (mailContactsView) mailContactsView.style.display = "flex";
      mailBodyContainer?.classList.add("in-detail");
    });
  }

  if (mailContactsAddBtn) {
    mailContactsAddBtn.addEventListener("click", () => {
      openMailContactModal("");
    });
  }

  if (mailContactsMobileBackBtn) {
    mailContactsMobileBackBtn.addEventListener("click", () => {
      mailBodyContainer?.classList.remove("in-detail");
      if (mailContactsView) mailContactsView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
    });
  }

  if (mailSearchInput) {
    mailSearchInput.addEventListener("input", () => {
      if (mailSearchClearBtn) {
        mailSearchClearBtn.style.display = mailSearchInput.value ? "block" : "none";
      }
      renderMailList();
    });
  }

  if (mailSearchClearBtn) {
    mailSearchClearBtn.addEventListener("click", () => {
      if (mailSearchInput) mailSearchInput.value = "";
      mailSearchClearBtn.style.display = "none";
      renderMailList();
    });
  }

  if (mailReplyBtn) {
    mailReplyBtn.addEventListener("click", () => {
      if (!S.currentIdentity || !activeMailId) return;
      const store = loadMailStore(S.currentIdentity.pubkey);
      const current = store.messages.find((m) => m.id === activeMailId);
      if (!current) return;
      const reply = buildReplyDraft(current);
      openMailComposer({
        to: reply.to,
        subject: reply.subject,
        content: reply.content,
        replyToId: current.id,
      });
    });
  }

  if (mailToggleReadBtn) {
    mailToggleReadBtn.addEventListener("click", () => {
      if (!S.currentIdentity || !activeMailId) return;
      const store = loadMailStore(S.currentIdentity.pubkey);
      const current = store.messages.find((m) => m.id === activeMailId);
      if (!current) return;
      const newStatus = !current.read;
      setMailReadStatus(S.currentIdentity.pubkey, current.id, newStatus);
      current.read = newStatus;
      if (mailToggleReadLabel) {
        mailToggleReadLabel.textContent = newStatus ? "Mark Unread" : "Mark Read";
      }
      if (newStatus) {
        freenet.markNotificationsReadWhere(S.currentIdentity, (n) => n.linkMailId === current.id);
      } else {
        freenet.recordLocalNotification(S.currentIdentity.pubkey, {
          id: `notif_mail_${current.id}`,
          type: "mail",
          from: current.fromAddress || current.from,
          text: `sent you an encrypted post-quantum mail: "${current.subject || "(No subject)"}"`,
          timestamp: current.timestamp,
          read: false,
          linkMailId: current.id,
        });
      }
      updateMailBadges();
      void updateNotificationsBadge();
      renderMailList();
    });
  }

  const mailBlockBtn = document.getElementById("mail-block-btn") as HTMLButtonElement | null;

  if (mailBlockBtn) {
    mailBlockBtn.addEventListener("click", async () => {
      if (!S.currentIdentity || !activeMailId) return;
      const fmail = getOrDeriveFmailIdentity();
      const msgs = loadMailStore(S.currentIdentity.pubkey, fmail).messages;
      const msg = msgs.find((m) => m.id === activeMailId);
      const key = msg ? mailSenderKey(msg.fromAddress) : "";
      if (!msg || !key) return void showToast("This sender cannot be blocked: no Freenet Mail address.", "warning");
      if (key === fmail?.inboxAddress) return void showToast("That is your own address.", "warning");
      if (!(await confirmDialog(`Block ${msg.fromAddress}? Their mail is hidden and no longer stored on this device. You can undo it in Contacts → Blocked senders.`, { danger: true }))) return;
      for (const m of msgs) {
        if (m.folder === "inbox" && mailSenderKey(m.fromAddress) === key) freenet.dismissNotification(S.currentIdentity, `notif_mail_${m.id}`);
      }
      const removed = blockMailSender(S.currentIdentity.pubkey, msg.fromAddress);
      activeMailId = null;
      renderMailList();
      void updateNotificationsBadge();
      if (mailReadView) mailReadView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
      mailBodyContainer?.classList.remove("in-detail");
      showToast(`Sender blocked${removed ? ` (${removed} message${removed === 1 ? "" : "s"} hidden)` : ""}.`, "info");
    });
  }

  if (mailDeleteBtn) {
    mailDeleteBtn.addEventListener("click", async () => {
      if (!S.currentIdentity || !activeMailId) return;
      if (await confirmDialog("Delete this message?", { danger: true })) {
        freenet.dismissNotification(S.currentIdentity, `notif_mail_${activeMailId}`);
        deleteMailAndSync(S.currentIdentity.pubkey, activeMailId);
        activeMailId = null;
        renderMailList();
        void updateNotificationsBadge();
        if (mailReadView) mailReadView.style.display = "none";
        if (mailEmptyView) mailEmptyView.style.display = "flex";
        mailBodyContainer?.classList.remove("in-detail");
        showToast("Message deleted.", "info");
      }
    });
  }

  if (mailSendBtn) {
    mailSendBtn.addEventListener("click", async () => {
      if (!S.currentIdentity) return;
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) {
        showToast("Identity not ready.", "error");
        return;
      }
      const to = mailToInput?.value || "";
      const subject = mailSubjectInput?.value || "";
      const content = mailContentInput?.value || "";

      if (mailComposeStatus) mailComposeStatus.textContent = "Encrypting & delivering...";
      mailSendBtn.disabled = true;

      try {
        const res = await sendMailMessage(
          S.currentIdentity.pubkey,
          fmail,
          to,
          subject,
          content,
          activeReplyToId || undefined,
          freenet.knownPeers,
          freenet
        );
        if (!res.success) {
          if (mailComposeStatus) mailComposeStatus.textContent = `❌ ${res.error || "Failed to send"}`;
          showToast(res.error || "Could not send mail", "error");
          return;
        }

        if (activeDraftId) {
          deleteMailAndSync(S.currentIdentity.pubkey, activeDraftId);
          activeDraftId = null;
        }

        if (res.networkDelivered) {
          showToast("✓ Mail sent & delivered to Freenet network!", "info");
        } else if (res.networkDetails?.startsWith("Network dispatch note:")) {
          showToast(`⚠ Saved locally, network delivery failed: ${res.networkDetails.replace("Network dispatch note: ", "")}`, "warning");
        } else if (res.networkDetails) {
          showToast(`✓ Mail sent (${res.networkDetails})`, "info");
        } else {
          showToast("✓ Mail sent!", "info");
        }
        activeMailFolder = "sent";
        renderMailList();
        void updateNotificationsBadge();
        if (res.message) {
          selectMail(res.message);
        }
      } finally {
        mailSendBtn.disabled = false;
        if (mailComposeStatus) mailComposeStatus.textContent = "";
      }
    });
  }

  if (mailSaveDraftBtn) {
    mailSaveDraftBtn.addEventListener("click", () => {
      if (!S.currentIdentity) return;
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) return;
      const to = mailToInput?.value || "";
      const subject = mailSubjectInput?.value || "";
      const content = mailContentInput?.value || "";

      const draft = saveDraftMessage(S.currentIdentity.pubkey, fmail, to, subject, content, activeDraftId || undefined);
      syncMailItem("drafts", draft);
      showToast("✓ Draft saved", "info");
      activeMailFolder = "drafts";
      renderMailList();
    });
  }

  if (mailCancelComposeBtn) {
    mailCancelComposeBtn.addEventListener("click", () => {
      if (mailComposeView) mailComposeView.style.display = "none";
      if (mailEmptyView) mailEmptyView.style.display = "flex";
      mailBodyContainer?.classList.remove("in-detail");
      if (mailToSuggestions) mailToSuggestions.style.display = "none";
    });
  }

  if (mailToInput) {
    mailToInput.addEventListener("input", () => {
      renderMailToSuggestions(mailToInput.value);
    });
    mailToInput.addEventListener("focus", () => {
      renderMailToSuggestions(mailToInput.value);
    });
    mailToInput.addEventListener("blur", () => {
      setTimeout(() => {
        if (mailToSuggestions) mailToSuggestions.style.display = "none";
      }, 250);
    });
  }

  if (mailContactsToggleBtn) {
    mailContactsToggleBtn.addEventListener("click", () => {
      if (mailToSuggestions && mailToSuggestions.style.display === "block") {
        mailToSuggestions.style.display = "none";
      } else {
        renderMailToSuggestions("");
        mailToInput?.focus();
      }
    });
  }

  if (mailImportContactBtn) {
    mailImportContactBtn.addEventListener("click", () => {
      openMailContactModal(mailToInput?.value.trim() || "");
    });
  }

  if (mailContactModalCloseBtn && mailContactModal) {
    mailContactModalCloseBtn.addEventListener("click", () => {
      mailContactModal.style.display = "none";
    });
  }

  if (mailContactModalCancelBtn && mailContactModal) {
    mailContactModalCancelBtn.addEventListener("click", () => {
      mailContactModal.style.display = "none";
    });
  }

  if (mailContactModalSaveBtn && mailContactModal) {
    mailContactModalSaveBtn.addEventListener("click", () => {
      if (!S.currentIdentity) {
        showToast("Please sign in first.", "info");
        return;
      }
      const rawName = mailContactNameInput?.value.trim() || "";
      const rawAddr = mailContactAddrInput?.value.trim() || "";
      if (!rawAddr) {
        showToast("Please enter a Freenet Mail token or address.", "error");
        return;
      }
      const parsed = parseFmailContactInput(rawAddr, rawName);
      if (!parsed) {
        showToast("Invalid Freenet Mail address or contact token format.", "error");
        return;
      }
      const saved = saveMailContact(S.currentIdentity.pubkey, {
        name: parsed.name,
        address: parsed.address,
      });
      syncMailItem("contacts", saved);
      safeStorage.flush();
      void durable.flush();
      mailContactModal.style.display = "none";
      showToast(`✓ Contact "${saved.name}" saved!`, "info");
      if (editingContactAddr) {
        editingContactAddr = "";
        renderMailContacts();
        renderMailList();
        return;
      }
      if (mailToInput) {
        mailToInput.value = `${saved.name} <${saved.address}>`;
        queueMicrotask(() => mailSubjectInput?.focus()); // the page is inert until the focus guard sees the popup closed
      }
    });
  }

  if (mailMobileBackBtn) {
    mailMobileBackBtn.addEventListener("click", () => {
      mailBodyContainer?.classList.remove("in-detail");
    });
  }

  if (mailComposeMobileBackBtn) {
    mailComposeMobileBackBtn.addEventListener("click", () => {
      mailBodyContainer?.classList.remove("in-detail");
    });
  }

  if (mailTokensBtn) {
    mailTokensBtn.addEventListener("click", () => openMailTokensModal());
  }

  if (mailUserAddressChip) {
    mailUserAddressChip.addEventListener("click", () => openMailTokensModal());
  }

  if (mailTokensModalCloseBtn && mailTokensModal) {
    mailTokensModalCloseBtn.addEventListener("click", () => {
      mailTokensModal.style.display = "none";
    });
  }

  if (modalFmailDoneBtn && mailTokensModal) {
    modalFmailDoneBtn.addEventListener("click", () => {
      mailTokensModal.style.display = "none";
    });
  }

  if (mailTokensModal) {
    mailTokensModal.addEventListener("click", (e) => {
      if (e.target === mailTokensModal) {
        mailTokensModal.style.display = "none";
      }
    });
  }

  if (modalCopyInboxBtn) {
    modalCopyInboxBtn.addEventListener("click", async () => {
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) return;
      try {
        await navigator.clipboard.writeText(fmail.inboxAddress);
        showToast("✓ Copied native Freenet Mail inbox address!", "info");
      } catch {
        void promptDialog("Copy inbox address:", { defaultValue: fmail.inboxAddress, readOnly: true });
      }
    });
  }

  if (modalCopyCardBtn) {
    modalCopyCardBtn.addEventListener("click", async () => {
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) return;
      try {
        await navigator.clipboard.writeText(fmail.contactCard);
        showToast("✓ Copied contact card token!", "info");
      } catch {
        void promptDialog("Copy contact token:", { defaultValue: fmail.contactCard, readOnly: true });
      }
    });
  }

  if (modalCopyFpBtn) {
    modalCopyFpBtn.addEventListener("click", async () => {
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) return;
      try {
        await navigator.clipboard.writeText(fmail.fingerprintFull);
        showToast("✓ Copied verification words!", "info");
      } catch {
        void promptDialog("Copy verification words:", { defaultValue: fmail.fingerprintFull, readOnly: true });
      }
    });
  }

  if (modalFmailCopyRecoveryBtn) {
    modalFmailCopyRecoveryBtn.addEventListener("click", async () => {
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) return;
      try {
        await navigator.clipboard.writeText(fmail.recoveryKey);
        showToast("✓ Copied recovery key! Paste in Freenet Mail -> Restore identity.", "info");
      } catch {
        void promptDialog("Copy recovery key:", { defaultValue: fmail.recoveryKey, readOnly: true });
      }
    });
  }

  if (modalFmailBackupBtn) {
    modalFmailBackupBtn.addEventListener("click", () => {
      const fmail = getOrDeriveFmailIdentity();
      if (!fmail) return;
      downloadIdentityBackup(fmail.alias, fmail.seeds);
      showToast("✓ Downloaded identity backup JSON", "info");
    });
  }
}

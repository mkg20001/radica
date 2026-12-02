// Messenger drawer rendering (moved from messengerChat.ts, TASK-050).
import type { ChatMessage } from "./types.ts";
import { fileExtensionIcon, formatBytes, formatMediaDuration, parseChatMedia } from "./chatMedia.ts";
import { escapeHtml, safeUrl } from "./html.ts";
import { renderIcon } from "./icons.ts";
import { formatClock } from "./messengerFormat.ts";

export function renderSharedMediaDrawerSection(messages: ChatMessage[]): string {
    const photos: { msgId: string; item: any }[] = [];
    const files: { msgId: string; item: any; sender: string; ts: number }[] = [];
    const audios: { msgId: string; item: any; sender: string; ts: number }[] = [];
    const links: { msgId: string; url: string; sender: string; ts: number }[] = [];

    const urlRegex = /(?:https?:\/\/|freenet:)[^\s<>"'`]+/gi;

    for (const m of messages) {
      const { items, caption } = parseChatMedia(m.text);
      for (const item of items) {
        if (item.kind === "img" || item.kind === "vnote") {
          photos.push({ msgId: m.id, item });
        } else if (item.kind === "file") {
          files.push({ msgId: m.id, item, sender: m.sender, ts: m.timestamp });
        } else if (item.kind === "audio" || item.kind === "voice") {
          audios.push({ msgId: m.id, item, sender: m.sender, ts: m.timestamp });
        }
      }
      const textToScan = caption || m.text;
      const matches = textToScan.match(urlRegex);
      if (matches) {
        for (const u of matches) {
          links.push({ msgId: m.id, url: u, sender: m.sender, ts: m.timestamp });
        }
      }
    }

    const total = photos.length + files.length + audios.length + links.length;
    if (total === 0) {
      return `
        <div class="rm-drawer-section">
          <h4>Shared Content</h4>
          <div style="font-size: 0.78rem; color: var(--rm-text-muted); padding: 4px 0;">No shared photos, files, or links yet.</div>
        </div>
      `;
    }

    let photosHtml = "";
    if (photos.length > 0) {
      photosHtml = `<div class="rm-shared-photos-grid">
        ${photos
          .map((p) => {
            if (p.item.kind === "vnote") {
              if (p.item.posterHash) {
                return `
          <div class="cm-card cm-card-img rm-shared-photo-item rm-shared-vnote-item" data-jump-msg="${escapeHtml(p.msgId)}" data-cm-kind="img" data-cm-hash="${escapeHtml(p.item.posterHash)}" data-cm-key="${escapeHtml(p.item.keyHex)}" data-cm-mime="image/jpeg" title="Jump to video message in chat">
            <div class="cm-img-wrap"><div class="cm-img-status">Decrypting…</div></div>
            <span class="rm-shared-vnote-tag">${renderIcon("video", { size: 11, className: "icon-xs" })} <span>${escapeHtml(formatMediaDuration(p.item.durationSec))}</span></span>
          </div>
        `;
              }
              return `
          <div class="rm-shared-photo-item rm-shared-vnote-placeholder" data-jump-msg="${escapeHtml(p.msgId)}" title="Jump to video message in chat">
            ${renderIcon("video", { size: 22 })}
            <span class="rm-shared-vnote-tag">${escapeHtml(formatMediaDuration(p.item.durationSec))}</span>
          </div>
        `;
            }
            return `
          <div class="cm-card cm-card-img rm-shared-photo-item" data-jump-msg="${escapeHtml(p.msgId)}" data-cm-kind="img" data-cm-hash="${escapeHtml(p.item.hash)}" data-cm-key="${escapeHtml(p.item.keyHex)}" data-cm-mime="${escapeHtml(p.item.mime || "image/jpeg")}" title="Jump to photo in chat">
            <div class="cm-img-wrap"><div class="cm-img-status">Decrypting…</div></div>
          </div>
        `;
          })
          .join("")}
      </div>`;
    } else {
      photosHtml = `<div class="rm-shared-empty">No photos shared in this chat.</div>`;
    }

    let filesHtml = "";
    if (files.length > 0) {
      filesHtml = `<div class="rm-shared-files-list">
        ${files
          .map((f) => {
            const icon = fileExtensionIcon(f.item.filename);
            const name = f.item.filename || "Attachment";
            const sz = formatBytes(f.item.sizeBytes);
            return `
            <div class="rm-shared-file-row" data-jump-msg="${escapeHtml(f.msgId)}" title="Jump to message">
              <span class="rm-shared-file-icon">${icon}</span>
              <div class="rm-shared-file-meta">
                <span class="rm-shared-file-name">${escapeHtml(name)}</span>
                <span class="rm-shared-file-sub">${escapeHtml(sz)} · ${escapeHtml(formatClock(f.ts))}</span>
              </div>
              <button type="button" class="rm-mini-act" title="Go to message">${renderIcon("arrowRight", { size: 12 })}</button>
            </div>
          `;
          })
          .join("")}
      </div>`;
    } else {
      filesHtml = `<div class="rm-shared-empty">No files shared in this chat.</div>`;
    }

    let audioHtml = "";
    if (audios.length > 0) {
      audioHtml = `<div class="rm-shared-files-list">
        ${audios
          .map((a) => {
            const name = a.item.kind === "voice" ? "Voice message" : (a.item.filename || "Audio memo");
            const dur = a.item.durationSec ? formatMediaDuration(a.item.durationSec) : "";
            const sz = formatBytes(a.item.sizeBytes);
            return `
            <div class="rm-shared-file-row" data-jump-msg="${escapeHtml(a.msgId)}" title="Jump to message">
              <span class="rm-shared-file-icon">${renderIcon("music", { size: 16 })}</span>
              <div class="rm-shared-file-meta">
                <span class="rm-shared-file-name">${escapeHtml(name)}</span>
                <span class="rm-shared-file-sub">${dur ? `${dur} · ` : ""}${escapeHtml(sz)} · ${escapeHtml(formatClock(a.ts))}</span>
              </div>
              <button type="button" class="rm-mini-act" title="Go to message">${renderIcon("arrowRight", { size: 12 })}</button>
            </div>
          `;
          })
          .join("")}
      </div>`;
    } else {
      audioHtml = `<div class="rm-shared-empty">No audio or voice memos shared in this chat.</div>`;
    }

    let linksHtml = "";
    if (links.length > 0) {
      linksHtml = `<div class="rm-shared-files-list">
        ${links
          .map((l) => {
            let domain = "";
            try {
              domain = new URL(l.url).hostname;
            } catch {
              domain = l.url.startsWith("freenet:") ? "Freenet Contract" : "Link";
            }
            return `
            <div class="rm-shared-file-row" data-jump-msg="${escapeHtml(l.msgId)}" title="Jump to message">
              <span class="rm-shared-file-icon">${renderIcon("link", { size: 16 })}</span>
              <div class="rm-shared-file-meta">
                <a href="${safeUrl(l.url)}" target="_blank" rel="noopener noreferrer" class="rm-shared-link-url" onclick="event.stopPropagation();">${escapeHtml(l.url)}</a>
                <span class="rm-shared-file-sub">${escapeHtml(domain)} · ${escapeHtml(formatClock(l.ts))}</span>
              </div>
              <button type="button" class="rm-mini-act" title="Go to message">${renderIcon("arrowRight", { size: 12 })}</button>
            </div>
          `;
          })
          .join("")}
      </div>`;
    } else {
      linksHtml = `<div class="rm-shared-empty">No links shared in this chat.</div>`;
    }

    return `
      <div class="rm-drawer-section rm-shared-media-section">
        <h4>Shared Content</h4>
        <div class="rm-media-tabs">
          <button type="button" class="rm-media-tab-btn active" data-media-tab="media">Media (${photos.length})</button>
          <button type="button" class="rm-media-tab-btn" data-media-tab="files">Files (${files.length})</button>
          <button type="button" class="rm-media-tab-btn" data-media-tab="audio">Audio (${audios.length})</button>
          <button type="button" class="rm-media-tab-btn" data-media-tab="links">Links (${links.length})</button>
        </div>
        <div class="rm-media-tab-pane" data-media-pane="media">${photosHtml}</div>
        <div class="rm-media-tab-pane" data-media-pane="files" style="display:none;">${filesHtml}</div>
        <div class="rm-media-tab-pane" data-media-pane="audio" style="display:none;">${audioHtml}</div>
        <div class="rm-media-tab-pane" data-media-pane="links" style="display:none;">${linksHtml}</div>
      </div>
    `;
  }

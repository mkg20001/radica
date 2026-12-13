// Messenger static DOM shell (moved from messengerChat.ts, TASK-050).
// A function, not a const: draftTranslateHtml must run at mount time.
import { renderIcon } from "./icons.ts";
import { draftTranslateHtml } from "./composeTranslate.ts";

export function messengerShellHtml(): string {
  return `
    <div id="migration-banner-chat" class="migration-banner rm-migration-banner" role="region" aria-label="Contract migration notice" hidden>
      <span class="migration-banner-text"></span>
      <button type="button" class="btn-primary btn-sm migration-banner-action">Download backup</button>
      <button type="button" class="btn-secondary btn-sm migration-banner-dismiss" title="Dismiss" aria-label="Dismiss migration notice">✕</button>
    </div>
    <div class="rm-workspace" id="rm-workspace">
      <!-- UNIFIED INBOX SIDEBAR -->
      <aside class="rm-inbox" aria-label="Conversations">
        <div class="rm-inbox-header">
          <div class="rm-inbox-title-wrap">
            <h2 class="rm-inbox-title" style="display: flex; align-items: center; gap: 8px;"><svg viewBox="0 0 24 24" class="svg-icon icon-md rm-title-icon-full"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><svg viewBox="0 0 34 34" class="svg-icon icon-md rm-title-icon-messenger" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 4v12"/><path d="M17 16c0-5 4-8 9-8-1 5-4 8-9 8z"/><path d="M17 16c-4 0-7-3-8-7 4 0 8 3 8 7z"/><path d="M17 16v4M17 20c-3 3-7 4-10 4M17 20c3 3 7 4 10 4M17 20v10"/></svg><span class="rm-title-text-full">Messages</span><span class="rm-title-text-messenger">Radica</span></h2>
            <div class="rm-node-pill" id="rm-node-pill">
              <span class="dot"></span>
              <span id="rm-node-label">Connecting to node…</span>
            </div>
          </div>
          <div class="rm-inbox-actions">
            <div class="rm-menu-wrap">
              <button type="button" class="rm-icon-btn" data-menu="rm-compose-menu" aria-haspopup="menu" aria-expanded="false" title="New chat, group or channel">
                <svg viewBox="0 0 24 24" class="svg-icon icon-md"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
              </button>
              <div class="rm-menu" id="rm-compose-menu" role="menu" hidden>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-new-chat"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span>New message</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-create-room"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg><span>New group</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-create-channel"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg><span>New channel</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-invite-code"><svg viewBox="0 0 24 24" class="svg-icon"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg><span>Join with invite code</span></button>
              </div>
            </div>
            <div class="rm-menu-wrap">
              <button type="button" class="rm-icon-btn" data-menu="rm-inbox-menu" aria-haspopup="menu" aria-expanded="false" title="More"><svg viewBox="0 0 24 24" class="svg-icon icon-md"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg></button>
              <div class="rm-menu" id="rm-inbox-menu" role="menu" hidden>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-identity"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M21 2l-2 2m-1.5 1.5L14 9l-1.5-1.5-2 2 1.5 1.5L9 14l-3-3a5.5 5.5 0 1 0 7.78 7.78l8.22-8.22V2h-3z"/></svg><span>Identity &amp; keys</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-edit-profile"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg><span>Edit profile</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-blocklists"><svg viewBox="0 0 24 24" class="svg-icon"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg><span>Blocked contacts</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-settings"><svg viewBox="0 0 24 24" class="svg-icon"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span>Settings</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-palette"><svg viewBox="0 0 24 24" class="svg-icon"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg><span>Switch palette</span></button>
              </div>
            </div>
            <button type="button" class="rm-icon-btn rm-narrow-only" id="rm-btn-inbox-close" title="Close chat and return to feed">${renderIcon("x", { className: "icon-sm" })}</button>
          </div>
        </div>

        <div class="rm-search-box">
          <div class="rm-search-inner">
            <svg viewBox="0 0 24 24" class="svg-icon icon-sm"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input
              type="text"
              id="rm-inbox-search"
              class="rm-search-input"
              placeholder="Search contacts, groups, or channels…"
              autocomplete="off"
            />
            <button type="button" class="rm-search-clear" id="rm-inbox-search-clear" title="Clear search">${renderIcon("x", { size: 12, className: "icon-xs" })}</button>
          </div>
        </div>

        <div class="rm-filter-bar" id="rm-filter-bar" role="group" aria-label="Filter conversations">
          <button type="button" class="rm-filter-chip active" data-filter="all" aria-pressed="true">All</button>
          <button type="button" class="rm-filter-chip" data-filter="unread" aria-pressed="false">Unread <span class="rm-chip-count" id="rm-chip-unread-count">0</span></button>
          <button type="button" class="rm-filter-chip" data-filter="dm" aria-pressed="false">DMs</button>
          <button type="button" class="rm-filter-chip" data-filter="priv" aria-pressed="false">Groups</button>
          <button type="button" class="rm-filter-chip" data-filter="channel" aria-pressed="false">Channels</button>
        </div>

        <div id="rm-inbox-player-slot"></div>

        <div class="rm-conv-list" id="rm-conv-list"></div>

      </aside>
      <div class="rm-resizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize conversation list"></div>

      <!-- ACTIVE CONVERSATION STAGE -->
      <main class="rm-stage">
        <header class="rm-chat-header">
          <div class="rm-header-left">
            <button type="button" class="rm-icon-btn rm-mobile-back" id="rm-btn-mobile-back" title="Back to conversations">
              <svg viewBox="0 0 24 24" class="svg-icon icon-md"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button type="button" class="rm-header-peer" id="rm-header-peer-trigger" title="Open contact / room details">
              <div id="rm-header-avatar-slot"></div>
              <div class="rm-header-info">
                <div class="rm-header-name-row">
                  <span class="rm-header-name" id="rm-header-title">Select a conversation</span>
                  <span class="rm-trust-pill" id="rm-header-trust-badge" style="display: none;"></span>
                </div>
                <div class="rm-header-sub" id="rm-header-subtitle">Choose a contact or room from the left sidebar</div>
              </div>
            </button>
            <!-- outside the peer button: a <button> nested in a <button> breaks the whole layout's HTML parse -->
            <button type="button" class="rm-ttl-toggle-btn" id="rm-btn-ttl-selector" style="display: none;" title="Disappearing messages timer">${renderIcon("clock", { size: 12 })} <span>Off</span></button>
          </div>

          <div class="rm-header-controls">
            <button type="button" class="rm-icon-btn" id="rm-btn-call-audio" style="display: none;" title="Voice call" aria-label="Voice call"><svg viewBox="0 0 24 24" class="svg-icon icon-sm" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg></button>
            <button type="button" class="rm-icon-btn" id="rm-btn-call-video" style="display: none;" title="Video call" aria-label="Video call">${renderIcon("video", { className: "icon-sm" })}</button>
            <button type="button" class="rm-icon-btn rm-walkie-btn" id="rm-btn-walkie" aria-pressed="false" title="Walkie-Talkie mode: fast 10s push-to-talk &amp; auto-play incoming voice notes">${renderIcon("radio", { className: "icon-sm" })}</button>
            <div class="rm-menu-wrap">
              <button type="button" class="rm-icon-btn" data-menu="rm-header-menu" aria-haspopup="menu" aria-expanded="false" title="More"><svg viewBox="0 0 24 24" class="svg-icon icon-md"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg></button>
              <div class="rm-menu" id="rm-header-menu" role="menu" hidden>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-thread-search"><svg viewBox="0 0 24 24" class="svg-icon"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><span>Search</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-drawer-toggle"><svg viewBox="0 0 24 24" class="svg-icon"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg><span>Info</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-invite-top" style="display: none;"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg><span>Invite members</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-safety-verify" style="display: none;"><svg viewBox="0 0 24 24" class="svg-icon"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg><span>Verify safety number</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-reset-secret" style="display: none;">${renderIcon("repeat", { size: 16 })}<span>Reset Secret session</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-fullwidth" title="Toggle full-width layout"><svg viewBox="0 0 24 24" class="svg-icon"><polyline points="18 8 22 12 18 16"/><polyline points="6 8 2 12 6 16"/><line x1="2" y1="12" x2="22" y2="12"/></svg><span>Full width</span></button>
                <button type="button" class="rm-menu-item" role="menuitem" id="rm-btn-fullscreen"><svg viewBox="0 0 24 24" class="svg-icon"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg><span>Full screen</span></button>
              </div>
            </div>
            <button type="button" class="rm-icon-btn" id="rm-btn-close" title="Close chat and return to feed">${renderIcon("x", { className: "icon-sm" })}</button>
          </div>
        </header>

        <div id="rm-player-slot"></div>

        <div class="rm-walkie-bar" id="rm-walkie-bar" hidden>
          <span class="rm-walkie-dot" aria-hidden="true"></span>
          <span class="rm-walkie-text" id="rm-walkie-text">Walkie-Talkie live · Auto-playing incoming voice</span>
          <button type="button" class="rm-walkie-resume" id="rm-walkie-resume" hidden>▶ Tap to play</button>
          <button type="button" class="rm-walkie-off" id="rm-walkie-off">Off</button>
        </div>

        <div class="rm-thread-search" id="rm-thread-search-bar">
          <svg viewBox="0 0 24 24" class="svg-icon icon-sm" style="color: var(--rm-text-muted);"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="text" id="rm-thread-search-input" placeholder="Find in conversation…" autocomplete="off" />
          <button type="button" class="rm-icon-btn" id="rm-thread-search-close" title="Close search">${renderIcon("x", { className: "icon-sm" })}</button>
        </div>

        <div class="rm-pinned-bar" id="rm-pinned-bar" style="display: none;">
          <div class="rm-pinned-content" id="rm-pinned-content" title="Jump to pinned message">
            <div class="rm-pinned-header">
              <span class="rm-pinned-icon">${renderIcon("pin", { size: 13, className: "icon-xs" })}</span>
              <span class="rm-pinned-label">Pinned Message</span>
            </div>
            <div class="rm-pinned-text" id="rm-pinned-text"></div>
          </div>
          <button type="button" class="rm-icon-btn rm-pinned-unpin-btn" id="rm-pinned-unpin-btn" title="Unpin message">${renderIcon("x", { size: 12, className: "icon-xs" })}</button>
        </div>

        <div class="rm-messages-scroller" id="rm-messages-scroller">
          <div class="rm-messages-track" id="rm-messages-track"></div>
        </div>

        <div class="rm-composer-outer" id="rm-composer-outer">
          <div class="rm-composer-track">
            <div class="rm-pinned-scroll-anchor" id="rm-scroll-bottom-anchor"></div>
            <div class="rm-reply-banner" id="rm-reply-banner">
              <div class="rm-reply-banner-text" id="rm-reply-banner-text"></div>
              <button type="button" class="rm-icon-btn" id="rm-reply-banner-cancel" style="width: 24px; height: 24px;" title="Cancel reply">${renderIcon("x", { size: 12, className: "icon-xs" })}</button>
            </div>

            <div class="rm-edit-banner" id="rm-edit-banner" style="display: none;">
              <span class="rm-edit-banner-icon">${renderIcon("edit", { size: 14, className: "icon-sm" })}</span>
              <div class="rm-edit-banner-text" id="rm-edit-banner-text">Editing message</div>
              <button type="button" class="rm-icon-btn" id="rm-edit-banner-cancel" style="width: 24px; height: 24px;" title="Cancel edit">${renderIcon("x", { size: 12, className: "icon-xs" })}</button>
            </div>
            <div class="rm-edit-media" id="rm-edit-media" hidden title="Attachments kept with the edit"></div>

            <div class="rm-media-stage" id="rm-media-stage">
              <div class="rm-media-stage-preview" id="rm-media-stage-preview"></div>
              <div class="rm-media-stage-info">
                <span class="rm-media-stage-label" id="rm-media-stage-label"></span>
                <span class="rm-media-stage-sub" style="display:inline-flex;align-items:center;gap:4px;">${renderIcon("lock", { size: 11, className: "icon-xs" })} Encrypted with random 256-bit AES-GCM key on Freenet</span>
              </div>
              <button type="button" class="rm-icon-btn" id="rm-media-stage-cancel" style="width: 26px; height: 26px;" title="Remove attachment">${renderIcon("x", { size: 12, className: "icon-xs" })}</button>
            </div>

            <input type="file" id="rm-file-image" accept="image/*" hidden />
            <input type="file" id="rm-file-audio" accept="audio/*,.mp3,.m4a,.ogg,.opus,.wav,.aac,.webm" hidden />
            <input type="file" id="rm-file-video" accept="video/*,.mp4,.webm,.mov,.m4v" capture="user" hidden />
            <input type="file" id="rm-file-doc" hidden />

            <div class="rm-mention-popup" id="rm-mention-popup" hidden></div>

            <div class="rm-attach-menu" id="rm-attach-menu">
              <button type="button" class="rm-attach-item" data-attach="voice">${renderIcon("mic", { className: "icon-sm" })}<span>Record Voice / Push-to-Talk</span></button>
              <button type="button" class="rm-attach-item" data-attach="vnote">${renderIcon("video", { className: "icon-sm" })}<span>Record Video Message (60s)</span></button>
              <button type="button" class="rm-attach-item" data-attach="image">${renderIcon("image", { className: "icon-sm" })}<span>Send Photo / Image</span></button>
              <button type="button" class="rm-attach-item" data-attach="audio">${renderIcon("music", { className: "icon-sm" })}<span>Send Audio File / Memo</span></button>
              <button type="button" class="rm-attach-item" data-attach="file">${renderIcon("fileText", { className: "icon-sm" })}<span>Send Document / File</span></button>
              <button type="button" class="rm-attach-item" data-attach="mention">${renderIcon("user", { className: "icon-sm" })}<span>Mention someone (@)</span></button>
              <button type="button" class="rm-attach-item" data-attach="poll">${renderIcon("barChart2", { className: "icon-sm" })}<span>Create FreePolls Poll</span></button>
              <button type="button" class="rm-attach-item" data-attach="room-link" id="rm-attach-room-link">${renderIcon("link", { className: "icon-sm" })}<span>Insert Room Invite Link</span></button>
              <button type="button" class="rm-attach-item" data-attach="my-key">${renderIcon("key", { className: "icon-sm" })}<span>Insert My Public Key</span></button>
              <label class="rm-attach-item rm-attach-translate" id="rm-attach-translate">
                ${renderIcon("globe", { className: "icon-sm" })}
                <span>Translate what I wrote</span>
                ${draftTranslateHtml("rm-composer-input")}
              </label>
            </div>

            <div class="rm-typing-bar" id="rm-typing-bar" style="display: none;">
              <span id="rm-typing-text"></span>
              <span class="rm-typing-dots"><span>.</span><span>.</span><span>.</span></span>
            </div>

            <div class="rm-ptt-bar" id="rm-ptt-bar" hidden>
              <span class="rm-ptt-dot" aria-hidden="true"></span>
              <span class="rm-ptt-timer" id="rm-ptt-timer">0:00</span>
              <div class="rm-ptt-meter" id="rm-ptt-meter" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>
              <span class="rm-ptt-hint" id="rm-ptt-hint">Release to send</span>
              <button type="button" class="rm-ptt-cancel" id="rm-ptt-cancel">Cancel</button>
              <button type="button" class="rm-ptt-send" id="rm-ptt-send" hidden>Send</button>
            </div>

            <div class="rm-vnote-recorder" id="rm-vnote-recorder" hidden>
              <div class="cm-vnote-stage rm-vnote-rec-stage">
                <progress class="cm-vnote-ring" id="rm-vnote-rec-ring" value="0" max="100" aria-label="Video recording progress" aria-valuetext="0:00 of 1:00"></progress>
                <div class="cm-vnote-circle">
                  <video class="cm-vnote-video rm-vnote-preview mirrored" id="rm-vnote-preview" width="208" height="208" autoplay muted playsinline></video>
                  <div class="cm-vnote-badge" id="rm-vnote-rec-timer">0:00 / 1:00</div>
                </div>
              </div>
              <div class="rm-vnote-rec-status" id="rm-vnote-rec-status">Recording circular video…</div>
              <div class="rm-vnote-rec-actions">
                <button type="button" class="rm-link-btn" id="rm-vnote-rec-cancel">Cancel</button>
                <button type="button" class="rm-link-btn" id="rm-vnote-rec-flip" title="Switch camera">${renderIcon("repeat", { size: 12, className: "icon-xs" })} <span>Flip</span></button>
                <button type="button" class="rm-link-btn" id="rm-vnote-rec-file" title="Choose video file">${renderIcon("folder", { size: 12, className: "icon-xs" })} <span>File</span></button>
                <button type="button" class="rm-icebreaker-btn rm-vnote-rec-send" id="rm-vnote-rec-send" style="margin-top:0;">Stop &amp; Send</button>
              </div>
            </div>

            <div class="rm-translate-chip" id="rm-translate-chip" hidden>
              <span id="rm-translate-chip-text"></span>
              <button type="button" class="rm-translate-undo" id="rm-translate-undo">Undo</button>
            </div>

            <form class="rm-composer-row" id="rm-composer-form">
              <button type="button" class="rm-plus-btn" id="rm-btn-attach" title="Attachments & Freenet actions">
                <svg viewBox="0 0 24 24" class="svg-icon icon-md"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              </button>
              <div class="rm-input-pill">
                <textarea
                  id="rm-composer-input"
                  class="rm-textarea"
                  rows="1"
                  autocomplete="off"
                  enterkeyhint="enter"
                  aria-label="Message"
                  placeholder="Write a message…"
                ></textarea>
              </div>
              <button type="button" class="rm-quick-media-btn" id="rm-btn-vnote" title="Record circular video message (up to 60s)" aria-label="Record video message">
                ${renderIcon("video", { className: "icon-sm" })}
              </button>
              <button type="button" class="rm-ptt-btn" id="rm-btn-ptt" title="Hold for Push-to-Talk (or tap to record)" aria-label="Push to talk voice message">
                ${renderIcon("mic", { className: "icon-md" })}
              </button>
              <button type="submit" class="rm-send-btn" id="rm-btn-send" title="Send message (Enter)" hidden>
                <svg viewBox="0 0 24 24" class="svg-icon icon-md" style="transform: translateX(1px);">
                  <line x1="22" y1="2" x2="11" y2="13" />
                  <polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
              </button>
            </form>
          </div>
        </div>
      </main>

      <!-- SLIDE-OVER INFO & MEMBERS DRAWER -->
      <aside class="rm-drawer" id="rm-info-drawer" aria-label="Conversation Details">
        <div class="rm-drawer-top">
          <button type="button" class="rm-icon-btn" id="rm-btn-drawer-close" title="Back to the conversation" aria-label="Back to the conversation"><svg viewBox="0 0 24 24" class="svg-icon icon-md"><polyline points="15 18 9 12 15 6"/></svg></button>
          <span id="rm-drawer-header-label">Details</span>
        </div>
        <div id="rm-drawer-content"></div>
      </aside>
    </div>

    <!-- REAL SHA-256 SAFETY NUMBER MODAL -->
    <div class="rm-modal-backdrop rm-page" id="rm-safety-modal" role="dialog" aria-modal="true" aria-labelledby="rm-safety-modal-title">
      <div class="rm-modal">
        <div class="rm-page-head" style="display: flex; justify-content: space-between; align-items: center;">
          <h3 id="rm-safety-modal-title">E2EE Safety Number</h3>
          <button type="button" class="rm-icon-btn" id="rm-safety-modal-close" aria-label="Close">${renderIcon("x", { className: "icon-sm rm-wide-only" })}<svg viewBox="0 0 24 24" class="svg-icon icon-md rm-narrow-back" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg></button>
        </div>
        <p style="margin: 0; font-size: 0.82rem; color: var(--rm-text-secondary); line-height: 1.45;">
          Numeric blocks computed via <b>SHA-256</b> over your real cryptographic keys (<code id="rm-safety-me-name" style="font-weight:700;"></code>) and <b id="rm-safety-peer-name"></b>'s keys. If they match on both devices, this session is end-to-end authentic.
        </p>
        <div class="rm-safety-grid" id="rm-safety-grid"></div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap;">
          <button type="button" class="rm-link-btn" id="rm-btn-copy-safety">Copy Safety Number</button>
          <button type="button" class="rm-icebreaker-btn" style="margin-top: 0; display: inline-flex; align-items: center; gap: 4px;" id="rm-btn-mark-verified">${renderIcon("check", { size: 14, className: "icon-xs" })} Mark Verified</button>
        </div>
      </div>
    </div>

    <!-- NEW CONVERSATION / START REAL DM MODAL (a page on phones) -->
    <div class="rm-modal-backdrop rm-page" id="rm-new-chat-modal" role="dialog" aria-modal="true" aria-labelledby="rm-new-chat-modal-title">
      <div class="rm-modal">
        <div class="rm-new-chat-head rm-page-head" style="display: flex; justify-content: space-between; align-items: center;">
          <h3 id="rm-new-chat-modal-title">New Conversation</h3>
          <input type="search" id="rm-new-chat-input" class="rm-field-input rm-new-chat-search" placeholder="Search name, @handle, key or contact card" aria-label="Search contacts, or enter an @handle, key or contact card" autocomplete="off" hidden />
          <button type="button" class="rm-icon-btn rm-new-chat-search-btn" id="rm-new-chat-search-btn" aria-label="Search contacts" title="Search">${renderIcon("search", { className: "icon-sm" })}</button>
          <button type="button" class="rm-icon-btn" id="rm-new-chat-close" aria-label="Close">${renderIcon("x", { className: "icon-sm rm-wide-only" })}<svg viewBox="0 0 24 24" class="svg-icon icon-md rm-narrow-back" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg></button>
        </div>
        <div class="rm-new-chat-go-row" id="rm-new-chat-go-row" hidden>
          <button type="button" class="rm-icebreaker-btn" id="rm-new-chat-go">Open DM</button>
          <button type="button" class="rm-icebreaker-btn secret" id="rm-new-chat-secret-go">${renderIcon("lock", { size: 14, className: "icon-xs" })} Secret</button>
        </div>
        <div class="rm-new-chat-actions rm-page-rows">
          <button type="button" class="rm-link-btn" id="rm-modal-create-room">${renderIcon("users", { size: 14, className: "icon-xs" })} New E2EE Group</button>
          <button type="button" class="rm-link-btn" id="rm-modal-join-room">${renderIcon("key", { size: 14, className: "icon-xs" })} Join with Invite Code</button>
          <button type="button" class="rm-link-btn" id="rm-modal-new-secret" style="color: #10b981; border-color: rgba(16, 185, 129, 0.4);">${renderIcon("lock", { size: 14, className: "icon-xs" })} New Secret Chat</button>
          <button type="button" class="rm-link-btn" id="rm-modal-copy-card" title="Your key as one line of text: whoever pastes it here can write to you even with no network">${renderIcon("key", { size: 14, className: "icon-xs" })} Copy my contact card</button>
          <button type="button" class="rm-link-btn" id="rm-modal-show-qr">${renderIcon("user", { size: 14, className: "icon-xs" })} My QR</button>
          <button type="button" class="rm-link-btn" id="rm-modal-scan-qr">${renderIcon("camera", { size: 14, className: "icon-xs" })} Scan a QR</button>
          <input type="file" id="rm-scan-qr-input" accept="image/*" capture="environment" hidden />
        </div>
        <p style="margin: 0; font-size: 0.74rem; line-height: 1.35; color: var(--rm-text-muted);">Contact card and QR let someone write to you even offline: they paste the card in search or scan the QR. Public keys and name only.</p>
        <div id="rm-my-qr" class="rm-my-qr" hidden></div>
        <div id="rm-qr-scanner" class="rm-qr-scanner" hidden>
          <div class="rm-qr-video-wrap">
            <video id="rm-qr-video" class="rm-qr-video" playsinline muted autoplay></video>
            <div class="rm-qr-frame" aria-hidden="true"></div>
          </div>
          <p class="rm-qr-hint" id="rm-qr-hint">Point your camera at a Radica contact QR code</p>
          <div class="rm-qr-actions">
            <button type="button" class="rm-link-btn" id="rm-qr-use-photo">Use photo instead</button>
            <button type="button" class="rm-link-btn" id="rm-qr-stop">Close camera</button>
          </div>
        </div>
        <div id="rm-nearby" class="rm-nearby" hidden>
          <label style="font-size: 0.75rem; font-weight: 700; color: var(--rm-text-muted); text-transform: uppercase;">Nearby (same Wi-Fi or hotspot)</label>
          <label class="rm-nearby-toggle"><input type="checkbox" id="rm-nearby-visible" /> Let people on this Wi-Fi find me</label>
          <div id="rm-nearby-list"></div>
        </div>
        <h4 class="rm-contacts-title">Contacts on Radica</h4>
        <div class="rm-contact-picker-list" id="rm-contact-picker-list"></div>
      </div>
    </div>

    <!-- REAL FREEPOLLS IN-CHAT CREATOR MODAL -->
    <div class="rm-modal-backdrop rm-page" id="rm-poll-modal" role="dialog" aria-modal="true" aria-labelledby="rm-poll-modal-title">
      <div class="rm-modal">
        <div class="rm-page-head" style="display: flex; justify-content: space-between; align-items: center;">
          <h3 id="rm-poll-modal-title">New FreePolls Poll</h3>
          <button type="button" class="rm-icon-btn" id="rm-poll-close" aria-label="Close">${renderIcon("x", { className: "icon-sm rm-wide-only" })}<svg viewBox="0 0 24 24" class="svg-icon icon-md rm-narrow-back" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg></button>
        </div>
        <p style="margin: 0; font-size: 0.8rem; color: var(--rm-text-secondary);">
          Publishes a live FreePolls contract on your Freenet node and sends an interactive poll to this conversation.
        </p>
        <input type="text" id="rm-poll-question" class="rm-field-input" placeholder="Poll question…" maxlength="300" />
        <textarea id="rm-poll-options" class="rm-field-input" rows="4" placeholder="One option per line (at least 2)…"></textarea>
        <label style="display: flex; align-items: center; gap: 8px; font-size: 0.82rem; color: var(--rm-text-secondary); cursor: pointer;">
          <input type="checkbox" id="rm-poll-multi" /> Allow multiple choices
        </label>
        <div style="display: flex; justify-content: flex-end; gap: 8px;">
          <button type="button" class="rm-link-btn" id="rm-poll-cancel">Cancel</button>
          <button type="button" class="rm-icebreaker-btn" id="rm-poll-submit" style="margin-top: 0;">Publish & Send</button>
        </div>
      </div>
    </div>
  `;
}

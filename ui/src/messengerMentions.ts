// @mention popup for the Messenger composer (moved from messengerChat.ts, TASK-050).
import { detectMentionTrigger, filterMentionCandidates, imeComposing } from "./messengerLogic.ts";
import { freenet } from "./freenet.ts";
import { escapeHtml } from "./html.ts";
import type { MessengerDeps } from "./messengerChat.ts";

export interface MentionsCtx {
  deps: MessengerDeps;
  rootEl: HTMLElement;
  composerInputEl: HTMLTextAreaElement;
  fitInput: () => void;
}

export function createMentions(ctx: MentionsCtx): { closeMentionPopup: () => void } {
  const { deps, rootEl, composerInputEl, fitInput } = ctx;

  // @mention popup: typing "@" opens a list of the current conversation's members, which narrows as more is typed.
  const mentionPopupEl = rootEl.querySelector("#rm-mention-popup") as HTMLElement;
  let mentionAt: number | null = null; // index of "@" in composerInputEl.value, or null while closed
  let mentionActiveIdx = 0;

  function mentionCandidates(): string[] {
    const st = deps.getActiveState();
    const me = deps.getIdentity()?.pubkey;
    const pks = st.privateRoom
      ? [...new Set(st.privateRoom.members)]
      : st.peer
        ? [st.peer]
        : [];
    return pks.filter((pk) => pk !== me);
  }

  function closeMentionPopup() {
    mentionAt = null;
    mentionPopupEl.hidden = true;
    mentionPopupEl.innerHTML = "";
  }

  function paintMentionActive() {
    mentionPopupEl.querySelectorAll<HTMLElement>(".rm-mention-item").forEach((el, i) => el.classList.toggle("active", i === mentionActiveIdx));
  }

  function renderMentionPopup(query: string) {
    const matches = filterMentionCandidates(
      mentionCandidates().map((pk) => ({ pk, name: deps.getAuthorDisplayName(pk), handle: freenet.handleOf(pk) || undefined })),
      query
    );
    if (!matches.length) {
      closeMentionPopup();
      return;
    }
    mentionActiveIdx = Math.min(mentionActiveIdx, matches.length - 1);
    mentionPopupEl.innerHTML = matches.map((c) => {
      const handleBadge = c.handle ? ` <small style="opacity:0.65;font-size:0.75rem;">@${escapeHtml(c.handle)}</small>` : "";
      return `<button type="button" class="rm-mention-item" data-pk="${escapeHtml(c.pk)}">${escapeHtml(c.name)}${handleBadge}</button>`;
    }).join("");
    paintMentionActive();
    mentionPopupEl.hidden = false;
  }

  function pickMention(pk: string) {
    if (mentionAt === null) return;
    const caret = composerInputEl.selectionStart ?? composerInputEl.value.length;
    const insertion = `@${pk} `;
    composerInputEl.value = composerInputEl.value.slice(0, mentionAt) + insertion + composerInputEl.value.slice(caret);
    const newCaret = mentionAt + insertion.length;
    closeMentionPopup();
    composerInputEl.focus();
    composerInputEl.setSelectionRange(newCaret, newCaret);
    fitInput();
  }

  function updateMentionState() {
    const caret = composerInputEl.selectionStart ?? 0;
    const trigger = detectMentionTrigger(composerInputEl.value.slice(0, caret));
    if (!trigger) {
      closeMentionPopup();
      return;
    }
    mentionAt = trigger.at;
    mentionActiveIdx = 0;
    renderMentionPopup(trigger.query);
  }

  mentionPopupEl.addEventListener("mousedown", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>(".rm-mention-item");
    if (btn?.dataset.pk) {
      e.preventDefault(); // keep focus (and selectionStart) on the textarea
      pickMention(btn.dataset.pk);
    }
  });
  composerInputEl.addEventListener("input", updateMentionState);
  composerInputEl.addEventListener("blur", () => setTimeout(closeMentionPopup, 0)); // after a click on the popup registers
  composerInputEl.addEventListener("keydown", (e) => {
    if (mentionAt === null || mentionPopupEl.hidden) return;
    if (imeComposing(e)) return e.stopPropagation(); // the key is the IME's: not for the list, nor for the page's Escape
    const items = Array.from(mentionPopupEl.querySelectorAll<HTMLElement>(".rm-mention-item"));
    if (!items.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      mentionActiveIdx = (mentionActiveIdx + 1) % items.length;
      paintMentionActive();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      mentionActiveIdx = (mentionActiveIdx - 1 + items.length) % items.length;
      paintMentionActive();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopImmediatePropagation(); // this conversation's Enter-to-send listener runs later and must not fire
      const pk = items[mentionActiveIdx]?.dataset.pk;
      if (pk) pickMention(pk);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeMentionPopup();
    }
  });

  return { closeMentionPopup };
}

// Drag/keyboard resizing of the desktop chat list. 76px = avatar rail; layout gating is CSS only.
import { safeStorage } from "./storage.ts";

const KEY = "radica_chat_sidebar_w";
const RAIL = 76;
const MIN = 260;

const maxWidth = (workspaceWidth: number) => Math.max(MIN, Math.min(480, workspaceWidth - 400));

export function sidebarWidth(raw: number, workspaceWidth: number): number {
  if (raw < 200) return RAIL;
  return Math.min(Math.max(raw, MIN), maxWidth(workspaceWidth));
}

export function sidebarKey(key: string, current: number, workspaceWidth: number): number | null {
  if (key === "Home") return RAIL;
  if (key === "End") return maxWidth(workspaceWidth);
  if (key === "ArrowLeft") return current <= MIN ? RAIL : sidebarWidth(Math.max(current - 16, MIN), workspaceWidth);
  if (key === "ArrowRight") return sidebarWidth(current <= RAIL ? MIN : current + 16, workspaceWidth);
  return null;
}

/** `handleEl` must directly follow the list element. Returns `apply()`: re-reads the saved width and shows it. */
export function initSidebarResize(workspaceEl: HTMLElement, handleEl: HTMLElement, onCompact: () => void): () => void {
  const list = handleEl.previousElementSibling as HTMLElement;
  let drag: { x: number; from: number; scale: number; width?: number } | null = null;

  const apply = () => {
    const raw = drag?.width ?? Number(safeStorage.getItem(KEY) || NaN);
    // A clamp for a small window is shown, never saved.
    const width = Number.isFinite(raw) ? sidebarWidth(raw, workspaceEl.offsetWidth) : null;
    if (width === null) workspaceEl.style.removeProperty("--rm-inbox-w");
    else workspaceEl.style.setProperty("--rm-inbox-w", `${width}px`);
    workspaceEl.classList.toggle("rm-compact", width === RAIL);
    handleEl.setAttribute("aria-valuemin", String(RAIL));
    handleEl.setAttribute("aria-valuemax", String(maxWidth(workspaceEl.offsetWidth)));
    handleEl.setAttribute("aria-valuenow", String(width ?? list.offsetWidth));
    if (width === RAIL && handleEl.offsetParent !== null) onCompact();
  };

  handleEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection while dragging
    handleEl.setPointerCapture(e.pointerId);
    // Pointer coordinates are zoomed, offsetWidth is not.
    const scale = workspaceEl.getBoundingClientRect().width / workspaceEl.offsetWidth || 1;
    drag = { x: e.clientX, from: list.offsetWidth, scale };
  });
  handleEl.addEventListener("pointermove", (e) => {
    if (!drag) return;
    drag.width = sidebarWidth(drag.from + (e.clientX - drag.x) / drag.scale, workspaceEl.offsetWidth);
    apply();
  });
  handleEl.addEventListener("lostpointercapture", () => {
    if (drag?.width !== undefined) safeStorage.setItem(KEY, String(drag.width));
    drag = null;
  });
  handleEl.addEventListener("keydown", (e) => {
    const width = sidebarKey(e.key, list.offsetWidth, workspaceEl.offsetWidth);
    if (width === null) return;
    e.preventDefault();
    safeStorage.setItem(KEY, String(width));
    apply();
  });
  window.addEventListener("resize", apply);
  apply();
  return apply;
}

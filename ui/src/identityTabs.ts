// Identity & keys page: tab state helper (TASK-089). Pure: no DOM, no storage.
// Signed out  -> visible tabs: access, fediverse, extra (default: access).
// Signed in   -> profile, access, devices, fediverse, extra (default: profile).
// Messenger mode hides "extra" (Mail + Supporter are both messenger-hide).
// "fediverse" (TASK-098) shows in Radica and Messenger; signed out it only explains, so Messenger's sign-in gate hides it.
// A tab that is not visible never resolves: it falls back to the default tab.

export const IDENTITY_TABS = ["profile", "access", "devices", "fediverse", "extra"] as const;
export type IdentityTab = (typeof IDENTITY_TABS)[number];

export interface IdentityTabContext {
  signedIn: boolean;
  messenger: boolean;
}

export const isIdentityTab = (v: unknown): v is IdentityTab =>
  typeof v === "string" && (IDENTITY_TABS as readonly string[]).includes(v);

export function visibleIdentityTabs(c: IdentityTabContext): IdentityTab[] {
  return IDENTITY_TABS.filter((t) => {
    if (!c.signedIn && (t === "profile" || t === "devices")) return false;
    if (c.messenger && t === "extra") return false;
    if (c.messenger && !c.signedIn && t === "fediverse") return false;
    return true;
  });
}

export function defaultIdentityTab(c: IdentityTabContext): IdentityTab {
  return c.signedIn ? "profile" : "access";
}

export function resolveIdentityTab(want: unknown, c: IdentityTabContext): IdentityTab {
  return isIdentityTab(want) && visibleIdentityTabs(c).includes(want) ? want : defaultIdentityTab(c);
}

export function nextIdentityTab(
  current: IdentityTab,
  key: string,
  c: IdentityTabContext,
): IdentityTab | null {
  const vis = visibleIdentityTabs(c);
  if (!vis.length) return null;
  const i = vis.indexOf(current);
  switch (key) {
    case "ArrowRight":
      return vis[(i + 1) % vis.length];
    case "ArrowLeft":
      return vis[(i <= 0 ? vis.length : i) - 1];
    case "Home":
      return vis[0];
    case "End":
      return vis[vis.length - 1];
    default:
      return null;
  }
}

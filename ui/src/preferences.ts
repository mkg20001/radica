// Preferences (Identity / Settings): theme, accent, translation language, offensive-word masking,
// circle-only, text size, interface width. Moved out of main.ts; initPreferences runs where the block was.
import { safeStorage } from "./storage";
import { renderIcon } from "./icons";
import { LANGS, READER_LANG_KEY, availableLangs, readerLang } from "./translate.ts";
import { escapeHtml } from "./html.ts";
import { setMaskBadWords } from "./caption.ts";
import { CIRCLE_ONLY_KEY } from "./circleMode.ts";
import { freenet } from "./freenet";
import { durable } from "./durable.ts";
import {
  callAudioOnly,
  callCaps,
  callVideoInWindow,
  canCall,
  canUseRtcNode,
  getCallDevices,
  getCallSettings,
  getLocalNodeUrl,
  hasCallDevices,
  getRtcNodeMode,
  isValidLocalNodeUrl,
  setCallEngine,
  setCallTransportEnabled,
  setLocalNodeUrl,
  setRtcNodeMode,
  transportsHere,
  type CallEngine,
  type CallTransport,
  type RtcNodeMode,
} from "./calls.ts";
import { CALL_PRIVACY, LIBP2P_VIDEO_NOTE, LIBP2P_VOICE_NOTE } from "./callPrivacy.ts";
import { enableCalls, onCallDevicesChange, openDeviceSetup } from "./callGlue.ts";
import { deviceSummary } from "./callDevices.ts";
import { getDebugMode, setDebugMode } from "./debugInfo.ts";

/** What the preferences need from main.ts: its state stays there. */
export interface PreferencesDeps {
  clearCards(): void;
  renderTimeline(): void;
  rerenderChat(): Promise<void>;
  reloadPosts(): Promise<void>;
  /** circle-only switched: main.ts updates the Explore title and the feed scope */
  onCircleOnly(on: boolean): void;
  /** text size applied: main.ts keeps the zoom and resyncs the mobile viewport */
  onZoom(zoom: number): void;
}

let deps: PreferencesDeps;

// Theme Elements
let themeToggleBtn: HTMLButtonElement | null = null;
let themeIcon: HTMLElement | null = null;
let widthToggleBtn: HTMLButtonElement | null = null;
let widthIcon: HTMLElement | null = null;
let themeSelect: HTMLSelectElement | null = null;
let accentSelect: HTMLSelectElement | null = null;
let langSelect: HTMLSelectElement | null = null;
let maskToggle: HTMLInputElement | null = null;
let circleToggle: HTMLInputElement | null = null;
let textSizeSelect: HTMLSelectElement | null = null;
let layoutWidthSelect: HTMLSelectElement | null = null;

// ---- Theme Management (Dark / Light Mode) ----

export function initTheme() {
  const saved = safeStorage.getItem("radica_theme") || safeStorage.getItem("spruce_theme");
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(saved || (prefersDark ? "dark" : "light"));
  // the sandboxed page storage does not outlive a session: the choice is kept on the node too
  if (!saved)
    void import("./delegate.ts")
      .then((m) => m.nodeGet("theme"))
      .then((t) => (t === "dark" || t === "light") && applyTheme(t), () => {});
}

function applyTheme(theme: string) {
  document.documentElement.setAttribute("data-theme", theme);
  if (themeIcon) {
    themeIcon.innerHTML = theme === "dark"
      ? renderIcon("sun", { className: "icon-md" })
      : renderIcon("moon", { className: "icon-md" });
  }
  if (themeToggleBtn) {
    themeToggleBtn.title = theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode";
  }
  const mobileThemeIcon = document.getElementById("mobile-theme-icon");
  if (mobileThemeIcon) {
    mobileThemeIcon.innerHTML = theme === "dark"
      ? renderIcon("sun", { className: "icon-md" })
      : renderIcon("moon", { className: "icon-md" });
  }
  const mobileThemeLabel = document.getElementById("mobile-theme-label");
  if (mobileThemeLabel) {
    mobileThemeLabel.textContent = theme === "dark" ? "Light mode" : "Dark mode";
  }
  if (themeSelect) {
    themeSelect.value = theme === "dark" ? "dark" : "light";
  }
}

function setThemeChoice(next: "light" | "dark") {
  applyTheme(next);
  safeStorage.setItem("radica_theme", next); // only a choice is kept: the system default is not
  void import("./delegate.ts").then((m) => m.nodePut("theme", next), () => {});
}

// ---- Colour theme (Identity page): the accent, on top of light / dark ----

function applyAccent(accent: string) {
  if (!accentSelect || !Array.from(accentSelect.options).some((o) => o.value === accent)) accent = ""; // a stored value this version does not know
  if (accent) document.documentElement.setAttribute("data-accent", accent);
  else document.documentElement.removeAttribute("data-accent");
  if (accentSelect) accentSelect.value = accent;
}

// ---- Translation language (Identity page) ----

function setReaderLang(lang: string) {
  safeStorage.setItem(READER_LANG_KEY, lang);
  if (langSelect) langSelect.value = readerLang();
  deps.clearCards(); // Translate buttons depend on it
  deps.renderTimeline();
}

// ---- Offensive words (Identity page): masked when reading, the reader's choice ----

export const MASK_BAD_WORDS_KEY = "radica_mask_bad_words";
function applyMaskBadWords(on: boolean) {
  safeStorage.setItem(MASK_BAD_WORDS_KEY, on ? "1" : "0");
  setMaskBadWords(on);
  if (maskToggle) maskToggle.checked = on;
  deps.clearCards();
  deps.renderTimeline();
  void deps.rerenderChat();
}

// ---- My circle only (Settings): fetch only the feeds of the people I follow, for a lighter node ----

function applyCircleOnly(on: boolean, reload = true) {
  safeStorage.setItem(CIRCLE_ONLY_KEY, on ? "1" : "0");
  freenet.circleOnly = on;
  if (circleToggle) circleToggle.checked = on;
  deps.onCircleOnly(on);
  if (reload) void deps.reloadPosts();
}

// ---- Text size (Settings): the whole interface scaled, for readers who find it small ----

const TEXT_SIZE_KEY = "radica_text_size";
const TEXT_SIZES = ["90", "100", "115", "130"];
function applyTextSize(v: string | null) {
  const pct = v && TEXT_SIZES.includes(v) ? v : "100";
  // zoom, not font-size: most of style.css is in px, so only zoom scales text, buttons and spacing together
  document.documentElement.style.zoom = pct === "100" ? "" : `${pct}%`;
  const zoom = Number(pct) / 100 || 1;
  // zoom scales vh/vw and px lengths too: CSS divides viewport units by this, so full-height pages still fit the screen
  document.documentElement.style.setProperty("--ui-zoom", String(zoom));
  if (textSizeSelect) textSizeSelect.value = pct;
  deps.onZoom(zoom);
}

// ---- Interface Width (Standard vs Full Width) ----

const FULLWIDTH_KEY = "radica_fullwidth";

export function applyFullWidth(on: boolean) {
  if (on) {
    document.documentElement.setAttribute("data-fullwidth", "true");
  } else {
    document.documentElement.removeAttribute("data-fullwidth");
  }
  if (widthIcon) {
    widthIcon.innerHTML = on
      ? `<svg viewBox="0 0 24 24" class="svg-icon icon-md" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 8 8 12 4 16"/><polyline points="20 8 16 12 20 16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`
      : `<svg viewBox="0 0 24 24" class="svg-icon icon-md" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 8 22 12 18 16"/><polyline points="6 8 2 12 6 16"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`;
  }
  if (widthToggleBtn) {
    widthToggleBtn.title = on ? "Switch to Standard Width" : "Switch to Full Width Layout";
    widthToggleBtn.setAttribute("aria-pressed", String(on));
  }
  if (layoutWidthSelect) {
    layoutWidthSelect.value = on ? "full" : "standard";
  }
  const rmFwBtn = document.getElementById("rm-btn-fullwidth");
  if (rmFwBtn) {
    rmFwBtn.setAttribute("aria-pressed", String(on));
    const label = rmFwBtn.querySelector("span");
    if (label) label.textContent = on ? "Standard width" : "Full width";
  }
}

export function setFullWidth(on: boolean) {
  applyFullWidth(on);
  safeStorage.setItem(FULLWIDTH_KEY, on ? "1" : "0");
  void import("./delegate.ts").then((m) => m.nodePut("fullwidth", on ? "1" : "0"), () => {});
}

export function initFullWidth() {
  const saved = safeStorage.getItem(FULLWIDTH_KEY);
  if (saved !== null) {
    applyFullWidth(saved === "1");
  } else {
    void import("./delegate.ts")
      .then((m) => m.nodeGet("fullwidth"))
      .then((v) => {
        if (v === "1" || v === "0") applyFullWidth(v === "1");
      }, () => {});
  }
}

export function reapplyDurablePreferences() {
  const savedTheme = safeStorage.getItem("radica_theme") || safeStorage.getItem("spruce_theme");
  if (savedTheme === "dark" || savedTheme === "light") applyTheme(savedTheme);
  const savedAccent = safeStorage.getItem("radica_accent");
  if (savedAccent !== null) applyAccent(savedAccent);
  const savedWidth = safeStorage.getItem(FULLWIDTH_KEY);
  if (savedWidth === "1" || savedWidth === "0") applyFullWidth(savedWidth === "1");
  const savedLang = safeStorage.getItem(READER_LANG_KEY);
  if (savedLang && LANGS[savedLang] && langSelect) langSelect.value = readerLang();
}

// ---- Calls (Settings): only in a native app that has them ----

const ENGINE_LABELS: Record<CallEngine, string> = {
  auto: "Automatic",
  webview: "Webview",
  rust: "Rust WebRTC (voice only)",
};

/** Two switches (TASK-095): WebRTC calls with its engine, libp2p calls with its rtc-node. Either, both or neither. */
function initCallSettings() {
  const section = document.getElementById("settings-calls-section");
  if (!section || !canCall()) return;
  section.style.display = "";

  const caps = callCaps();
  const here = transportsHere(caps);
  const settings = getCallSettings();
  // the notes say what the confirm dialog says: one wording, in callPrivacy.ts. libp2p adds what its media carries here:
  // video by the call window's VP8 (Linux/macOS, TASK-096), voice only (an older host there), or nothing (Windows)
  const libp2pMedia = callVideoInWindow().includes("libp2p") ? LIBP2P_VIDEO_NOTE : callAudioOnly().includes("libp2p") ? LIBP2P_VOICE_NOTE : "";
  const notes: Record<CallTransport, string> = { webrtc: CALL_PRIVACY.webrtc, libp2p: [CALL_PRIVACY.libp2p, libp2pMedia].filter(Boolean).join(" ") };
  for (const t of ["webrtc", "libp2p"] as const) {
    const block = document.getElementById(`calls-${t}-block`) as HTMLElement;
    block.hidden = !here.includes(t);
    (document.getElementById(`calls-${t}-note`) as HTMLElement).textContent = notes[t];
    const toggle = document.getElementById(`calls-${t}-toggle`) as HTMLInputElement;
    toggle.checked = settings[t];
    // on asks first (that transport's privacy note); off needs no confirm. `enableCalls` checks the box itself.
    toggle.addEventListener("change", async () => {
      if (!toggle.checked) setCallTransportEnabled(t, false);
      else if (!(await enableCalls(t))) toggle.checked = false;
    });
  }

  // the engine choice only matters with more than one WebRTC backend here
  const engines = (["webview", "rust"] as const).filter((b) => caps.includes(b));
  (document.getElementById("call-engine-field") as HTMLElement).hidden = engines.length < 2;
  const help = document.getElementById("calls-engine-help") as HTMLElement;
  // one engine: no choice to explain, but Rust WebRTC alone (Linux) still means voice only
  if (engines.length < 2) {
    help.hidden = engines[0] !== "rust";
    help.textContent = "On this device WebRTC calls use Rust WebRTC: voice only.";
  }
  const select = document.getElementById("call-engine-select") as HTMLSelectElement;
  for (const e of ["auto", ...engines] as CallEngine[]) select.add(new Option(ENGINE_LABELS[e], e));
  // an engine this app does not have (storage shared with another build) shows as Automatic, which is what runs
  select.value = engines.includes(settings.engine as "webview" | "rust") ? settings.engine : "auto";
  select.addEventListener("change", () => setCallEngine(select.value as CallEngine));

  initRtcNodeSettings();
  initCallDeviceSettings();
}

/** Camera and microphone (TASK-099): the summary of the choice and **Choose…** (the call window in device setup mode).
 *  Only on a host with the `devices` capability: Android and older desktops use the default devices, as before. */
function initCallDeviceSettings() {
  const block = document.getElementById("calls-devices-block");
  if (!block || !hasCallDevices()) return;
  block.hidden = false;
  const summary = document.getElementById("calls-devices-summary") as HTMLElement;
  // device names are text only
  const show = () => void (summary.textContent = deviceSummary(getCallDevices()));
  show();
  // saved in the setup window or from a call's Devices menu
  onCallDevicesChange(show);
  document.getElementById("calls-devices-btn")?.addEventListener("click", () => void openDeviceSetup());
}

/** Built-in or local rtc-node, and the local node's URL: desktop apps with rtc-node only. */
function initRtcNodeSettings() {
  const row = document.getElementById("rtc-node-row");
  if (!row || !canUseRtcNode()) return;
  row.hidden = false;

  const mode = document.getElementById("rtc-node-mode-select") as HTMLSelectElement;
  const urlField = document.getElementById("rtc-node-url-field") as HTMLElement;
  const url = document.getElementById("rtc-node-url-input") as HTMLInputElement;
  const error = document.getElementById("rtc-node-url-error") as HTMLElement;

  const showError = (on: boolean) => {
    error.hidden = !on;
    url.setAttribute("aria-invalid", String(on));
  };
  const showMode = (m: RtcNodeMode) => {
    mode.value = m;
    urlField.hidden = m !== "local";
  };

  showMode(getRtcNodeMode());
  url.value = getLocalNodeUrl();
  mode.addEventListener("change", () => {
    const m: RtcNodeMode = mode.value === "local" ? "local" : "builtin";
    setRtcNodeMode(m);
    showMode(m);
  });
  // `change` fires on blur and on Enter: save then, and say why when the URL is refused
  url.addEventListener("change", () => {
    const v = url.value.trim();
    url.value = v;
    showError(!setLocalNodeUrl(v));
  });
  // a refused URL being fixed: the error goes as soon as it is valid again
  url.addEventListener("input", () => {
    if (!error.hidden && isValidLocalNodeUrl(url.value.trim())) showError(false);
  });
}

// ---- Debug mode (Settings → Advanced): the Debug page in the rail, every platform ----

function applyDebugMode(on: boolean) {
  const btn = document.getElementById("open-debug-btn");
  if (btn) btn.hidden = !on;
  // turned off while the Debug page is open: close it the way its own button does
  const page = document.getElementById("debug-modal");
  if (!on && page && page.style.display !== "none" && page.style.display !== "") document.getElementById("debug-close-btn")?.click();
}

function initDebugSettings() {
  const toggle = document.getElementById("debug-mode-toggle") as HTMLInputElement | null;
  const on = getDebugMode();
  applyDebugMode(on);
  if (!toggle) return;
  toggle.checked = on;
  toggle.addEventListener("change", () => {
    setDebugMode(toggle.checked);
    applyDebugMode(toggle.checked);
  });
}

export function initPreferences(d: PreferencesDeps): void {
  deps = d;
  themeToggleBtn = document.getElementById("theme-toggle-btn") as HTMLButtonElement | null;
  themeIcon = document.getElementById("theme-icon") as HTMLElement | null;
  widthToggleBtn = document.getElementById("width-toggle-btn") as HTMLButtonElement | null;
  widthIcon = document.getElementById("width-icon") as HTMLElement | null;
  themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") || "light";
      setThemeChoice(current === "dark" ? "light" : "dark");
    });
  }

  document.getElementById("mobile-theme-btn")?.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "light";
    setThemeChoice(current === "dark" ? "light" : "dark");
  });

  if (themeSelect) {
    themeSelect.addEventListener("change", () => {
      setThemeChoice(themeSelect!.value === "dark" ? "dark" : "light");
    });
  }

  accentSelect = document.getElementById("accent-select") as HTMLSelectElement | null;
  if (accentSelect) {
    const savedAccent = safeStorage.getItem("radica_accent");
    applyAccent(savedAccent || "");
    accentSelect.addEventListener("change", () => {
      applyAccent(accentSelect!.value);
      safeStorage.setItem("radica_accent", accentSelect!.value);
      void import("./delegate.ts").then((m) => m.nodePut("accent", accentSelect!.value), () => {});
    });
    // like the theme, the choice is kept on the node too
    if (savedAccent === null)
      void import("./delegate.ts")
        .then((m) => m.nodeGet("accent"))
        .then((a) => a && applyAccent(a), () => {});
  }

  langSelect = document.getElementById("translate-lang-select") as HTMLSelectElement | null;
  if (langSelect) {
    langSelect.innerHTML = availableLangs().map((l) => `<option value="${l}">${escapeHtml(LANGS[l])}</option>`).join("");
    langSelect.value = readerLang();
    langSelect.addEventListener("change", () => {
      setReaderLang(langSelect!.value);
      void import("./delegate.ts").then((m) => m.nodePut("lang", langSelect!.value), () => {});
    });
    // like the theme, the choice is kept on the node too: the sandboxed page storage does not outlive a session
    if (!safeStorage.getItem(READER_LANG_KEY))
      void import("./delegate.ts")
        .then((m) => m.nodeGet("lang"))
        .then((l) => l && LANGS[l] && setReaderLang(l), () => {});
  }

  maskToggle = document.getElementById("mask-bad-words-toggle") as HTMLInputElement | null;
  setMaskBadWords(safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0");
  if (maskToggle) {
    maskToggle.checked = safeStorage.getItem(MASK_BAD_WORDS_KEY) !== "0";
    maskToggle.addEventListener("change", () => {
      applyMaskBadWords(maskToggle!.checked);
      void import("./delegate.ts").then((m) => m.nodePut("mask-bad-words", maskToggle!.checked ? "1" : "0"), () => {});
    });
    // kept on the node too: the sandboxed page storage does not outlive a session
    if (safeStorage.getItem(MASK_BAD_WORDS_KEY) === null)
      void import("./delegate.ts")
        .then((m) => m.nodeGet("mask-bad-words"))
        .then((v) => v === "0" && applyMaskBadWords(false), () => {});
  }

  circleToggle = document.getElementById("circle-only-toggle") as HTMLInputElement | null;
  if (safeStorage.getItem(CIRCLE_ONLY_KEY) === "1") applyCircleOnly(true, false); // before init loads the first timeline
  if (circleToggle) {
    circleToggle.addEventListener("change", () => {
      applyCircleOnly(circleToggle!.checked);
      void import("./delegate.ts").then((m) => m.nodePut("circle-only", circleToggle!.checked ? "1" : "0"), () => {});
    });
    // kept on the node too: the sandboxed page storage does not outlive a session
    if (safeStorage.getItem(CIRCLE_ONLY_KEY) === null)
      void import("./delegate.ts")
        .then((m) => m.nodeGet("circle-only"))
        .then((v) => v === "1" && applyCircleOnly(true), () => {});
  }

  textSizeSelect = document.getElementById("text-size-select") as HTMLSelectElement | null;
  applyTextSize(safeStorage.getItem(TEXT_SIZE_KEY));
  // after a node restart the page storage is empty: sign-in brings the durable key back from the node, apply it then
  void durable.ready.then(() => applyTextSize(safeStorage.getItem(TEXT_SIZE_KEY)));
  textSizeSelect?.addEventListener("change", () => {
    safeStorage.setItem(TEXT_SIZE_KEY, textSizeSelect!.value);
    applyTextSize(textSizeSelect!.value);
  });

  layoutWidthSelect = document.getElementById("layout-width-select") as HTMLSelectElement | null;
  initFullWidth();
  initCallSettings();
  initDebugSettings();

  if (widthToggleBtn) {
    widthToggleBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-fullwidth") === "true";
      setFullWidth(!current);
    });
  }

  if (layoutWidthSelect) {
    layoutWidthSelect.addEventListener("change", () => {
      setFullWidth(layoutWidthSelect!.value === "full");
    });
  }
}

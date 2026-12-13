// Debug view (TASK-092): what the app and its rtc-node are doing, for a bug report. Shown from the rail only with
// Settings → Advanced → Debug mode on. Everything the host sends is set with `textContent`; the connection graph SVG
// from rtc-node only ever goes into an `<img>` through `graphImageSrc` (an image cannot run script in this page).
import { withBusy } from "./busy.ts";
import { currentCallDebug } from "./callGlue.ts";
import { canUseRtcNode } from "./calls.ts";
import { DEBUG_REFRESH_MS, collectDebugInfo, debugReportText, graphImageSrc, type DebugInfo } from "./debugInfo.ts";
import { promptDialog, showToast } from "./dialogs.ts";
import { requestRtcGraph, requestRtcStatus, rtcHost, type RtcStatus } from "./rtcHost.ts";

export interface DebugPage {
  /** The page was just shown: render now and refresh while it stays visible. */
  open(): void;
}

const STATE_LABELS: Record<RtcStatus["state"], string> = {
  off: "not running",
  downloading: "downloading",
  starting: "starting",
  running: "running",
  approval: "waiting for approval",
  error: "error",
};

const BACKEND_LABELS: Record<string, string> = {
  auto: "Automatic",
  webview: "Webview (WebRTC)",
  rust: "Rust WebRTC",
  libp2p: "libp2p (rtc-node)",
};

const UNAVAILABLE = "rtc-node is not available in this app (desktop apps only).";

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function megabytes(n: number): string {
  return `${(n / 1e6).toFixed(1)} MB`;
}

/** One `<dt>`/`<dd>` pair, text only. */
function row(dl: HTMLElement, label: string, value: string, mono = false): HTMLElement {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  if (mono) dd.className = "debug-mono";
  dl.append(dt, dd);
  return dd;
}

const CALL_STATE_LABELS: Record<NonNullable<DebugInfo["call"]>["state"], string> = {
  ringing: "ringing",
  connecting: "connecting",
  connected: "connected",
};

/** A PeerId row: the full id alone in a `<code>` (one click selects it to copy), a note beside it. Text only. */
function idRow(dl: HTMLElement, label: string, id: string | null, note = ""): void {
  const dd = row(dl, label, id ? "" : "none");
  if (!id) return;
  const code = document.createElement("code");
  code.className = "debug-mono debug-select";
  code.textContent = id;
  dd.append(code);
  if (note) dd.append(` ${note}`);
}

function listItems(list: HTMLElement, items: string[], empty: string): void {
  list.replaceChildren();
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "debug-empty";
    li.textContent = empty;
    list.append(li);
    return;
  }
  for (const text of items) {
    const li = document.createElement("li");
    li.className = "debug-mono";
    li.textContent = text;
    list.append(li);
  }
}

function stringify(x: unknown): string {
  try {
    return JSON.stringify(x, null, 2) ?? String(x);
  } catch {
    return String(x);
  }
}

export function createDebugPage(page: HTMLElement): DebugPage {
  const updated = byId("debug-updated");
  const appDl = byId("debug-app-dl");
  const callsDl = byId("debug-calls-dl");
  const callSection = byId("debug-call-section");
  const callDl = byId("debug-call-dl");
  const rtcNote = byId("debug-rtc-note");
  const rtcDl = byId("debug-rtc-dl");
  const connectBtn = byId<HTMLButtonElement>("debug-connect-btn");
  const connectHelp = byId("debug-connect-help");
  const addrs = byId("debug-addrs");
  const graphNote = byId("debug-graph-note");
  const graphBox = byId("debug-graph-box");
  const graphImg = byId<HTMLImageElement>("debug-graph-img");
  const nodeStatus = byId("debug-node-status");
  const events = byId("debug-events");
  const copyBtn = byId<HTMLButtonElement>("debug-copy-btn");

  let last: DebugInfo = collectDebugInfo(null, currentCallDebug());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  const visible = () => page.style.display !== "none" && page.style.display !== "" && !document.hidden;

  function renderGraph(svg: string | null, note: string): void {
    if (svg) {
      graphImg.src = graphImageSrc(svg);
      graphBox.hidden = false;
      graphNote.hidden = true;
    } else {
      graphImg.removeAttribute("src");
      graphBox.hidden = true;
      graphNote.hidden = false;
      graphNote.textContent = note;
    }
  }

  /** `missing`: what to say in the rtc-node section when there is no status. */
  function render(info: DebugInfo, missing: string): void {
    last = info;
    const rtc = info.rtc;

    appDl.replaceChildren();
    row(appDl, "App", info.app);
    row(appDl, "Version", info.version ?? "unknown");
    row(appDl, "Platform", info.platform);
    row(appDl, "App mode", info.appMode);
    if (rtc) row(appDl, "Host", `${rtc.os} ${rtc.arch} (app ${rtc.version})`);

    callsDl.replaceChildren();
    row(callsDl, "Calls", info.callsEnabled ? "on" : "off");
    row(callsDl, "WebRTC calls", info.webrtc ? `on (${BACKEND_LABELS[info.engine] ?? info.engine})` : "off");
    row(callsDl, "libp2p calls", info.libp2p ? "on" : "off");
    row(callsDl, "Backends in this app", info.caps.length ? info.caps.map((b) => BACKEND_LABELS[b] ?? b).join(", ") : "none");
    row(callsDl, "rtc-node mode", info.nodeMode === "local" ? "Local" : "Built-in");
    if (rtc) row(callsDl, "libp2p media", rtc.media === "native" ? "in the app (voice only)" : "in the call window (audio and video)");

    // the call on now (TASK-095): shown only while there is one
    const call = info.call;
    callDl.replaceChildren();
    callSection.hidden = !call;
    if (call) {
      row(callDl, "With", `${call.peerName} (${call.role === "caller" ? "outgoing" : "incoming"}, ${CALL_STATE_LABELS[call.state] ?? call.state})`);
      row(callDl, "Transport", call.transport === "libp2p" ? "libp2p" : call.transport === "webrtc" ? "WebRTC" : "not chosen yet");
      idRow(callDl, "My PeerId", call.me);
      idRow(callDl, "Peer's PeerId", call.peer, call.peer && call.confirmed ? "(confirmed)" : "");
      if (call.path) row(callDl, "Path", call.path);
    }

    rtcDl.replaceChildren();
    const approval = !!rtc && rtc.mode === "local" && rtc.state === "approval";
    connectBtn.hidden = connectHelp.hidden = !approval;
    if (!rtc) {
      rtcNote.hidden = false;
      rtcNote.textContent = missing;
      listItems(addrs, [], "None.");
      renderGraph(null, "No graph yet.");
      nodeStatus.textContent = "None.";
      listItems(events, [], "None.");
      return;
    }
    rtcNote.hidden = true;
    let state = STATE_LABELS[rtc.state] ?? rtc.state;
    if (rtc.state === "downloading" && rtc.download)
      state += rtc.download.total
        ? ` ${Math.floor((100 * rtc.download.received) / rtc.download.total)}% of ${megabytes(rtc.download.total)}`
        : ` ${megabytes(rtc.download.received)}`;
    row(rtcDl, "State", state);
    row(rtcDl, "Wanted", rtc.wanted ? "yes" : "no (libp2p calls off)");
    row(rtcDl, "Build for this OS", rtc.available ? "yes" : "no");
    row(rtcDl, "Mode", rtc.mode === "local" ? "Local" : "Built-in");
    row(rtcDl, "URL", rtc.url ?? "none", true);
    if (rtc.error) row(rtcDl, "Error", rtc.error);
    row(rtcDl, "Peer id", rtc.peerId ?? "unknown", true);
    row(rtcDl, "Hint", rtc.hint || "none", true);
    row(rtcDl, "Grant", rtc.grant === "builtin" ? "built-in token" : rtc.grant === "token" ? "approved" : "none");
    if (rtc.sessions !== null) row(rtcDl, "Sessions", String(rtc.sessions));
    if (rtc.channels !== null) row(rtcDl, "Channels", String(rtc.channels));

    listItems(
      addrs,
      rtc.addrs ?? [],
      rtc.addrs === null ? "Only the built-in node lists its addresses." : "None yet.",
    );
    nodeStatus.textContent = rtc.nodeStatus ? stringify(rtc.nodeStatus) : "None.";
    listItems(
      events,
      rtc.events.map((e) => `${new Date(e.at).toLocaleTimeString()}  ${JSON.stringify(e.event)}`),
      "None yet.",
    );
  }

  async function refresh(): Promise<void> {
    const rtcAvailable = canUseRtcNode();
    const status = rtcAvailable ? await requestRtcStatus() : null;
    if (!visible()) return;
    render(collectDebugInfo(status, currentCallDebug()), rtcAvailable ? "The app did not answer. It is asked again in a few seconds." : UNAVAILABLE);
    if (status?.state === "running") {
      const graph = await requestRtcGraph();
      if (!visible()) return;
      renderGraph(graph?.svg ?? null, graph?.error || "No graph yet.");
    } else if (status) renderGraph(null, "The graph shows while rtc-node is running.");
    updated.textContent = `Refreshed at ${new Date().toLocaleTimeString()}, every ${Math.round(DEBUG_REFRESH_MS / 1000)} seconds while this page is open.`;
  }

  /** One refresh at a time; the next starts `DEBUG_REFRESH_MS` after the last one ended, and only while visible. */
  function loop(): void {
    clearTimeout(timer);
    timer = undefined;
    if (running || !visible()) return;
    running = true;
    void refresh()
      .catch((e) => console.warn("[Debug] refresh:", e))
      .finally(() => {
        running = false;
        if (visible()) timer = setTimeout(loop, DEBUG_REFRESH_MS);
      });
  }

  function stop(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  // hidden by its button, by another rail page or by the app going to the background: no more requests to the host
  new MutationObserver(() => (visible() ? loop() : stop())).observe(page, { attributes: true, attributeFilter: ["style"] });
  document.addEventListener("visibilitychange", () => (visible() ? loop() : stop()));

  connectBtn.addEventListener("click", () => {
    void withBusy(connectBtn, "Waiting for approval…", async () => {
      if (!rtcHost({ v: 1, op: "connect" })) {
        showToast("rtc-node is not available in this app.", "warning");
        return;
      }
      showToast("Approve Radica on the rtc-node page in your browser.", "info");
      await refresh();
    }).catch((e) => console.warn("[Debug] connect:", e));
  });

  copyBtn.addEventListener("click", async () => {
    const text = debugReportText(last);
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        showToast("Debug info copied.", "info");
        return;
      }
    } catch {}
    // the sandboxed page may not reach the clipboard: let the reader copy it by hand
    await promptDialog("Copy the debug info:", { defaultValue: text, readOnly: true });
  });

  return {
    open() {
      if (!last.rtc) render({ ...last, call: currentCallDebug() }, canUseRtcNode() ? "Asking the app…" : UNAVAILABLE);
      loop();
    },
  };
}

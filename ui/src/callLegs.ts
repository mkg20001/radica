// The call window's legs (TASK-095). A dual caller offers WebRTC and libp2p at once: each window leg prepares its offer
// without opening any device (`CallMedia.prepare`), the host prepares its own (`rust`, native libp2p: "host" here), and
// the callee's accept picks one. Only then do devices open, on the chosen leg alone; the others close (their peer
// connection or rtc-node WebSocket with them). Also the callee's "Enable … and answer". Imports only types: the media
// factories come in through deps, so `ui/tests` drives it with fakes. Single-transport calls do not use this file.
import type { CallDevices } from "./callDevices.ts";
import type { CallMedia, CallMediaDeps } from "./callMedia.ts";
import type { CallNodeAccess } from "./callLibp2p.ts";
import type { CallDescription, CallMediaKind, CallTransport, WindowOpen } from "./calls.ts";

export interface CallLegsDeps {
  /** The window's webview media: `createCallMedia(deps)`. */
  webrtc(deps: CallMediaDeps): CallMedia;
  /** The window's libp2p media: `createCallLibp2p(access, deps, hooks)` with the window's approval hooks. */
  libp2p(access: CallNodeAccess, deps: CallMediaDeps): CallMedia;
  /** Window -> host (`cw:`); the window adds `v` and `call`. */
  post(msg: Record<string, unknown>): void;
  /** The window's own handlers, for the chosen leg only (connection state, remote stream, device fallback). */
  media: CallMediaDeps;
}

/** A leg's media once chosen: the window's `CallMedia`, or "host" when the host carries it (controls only). */
export type ChosenLeg = CallMedia | "host";

/** rtc-node access from an `open` (or its `also`) or an `op: "node"`; null without a URL. */
export function nodeAccess(m: { node?: string; nodeToken?: string; nodeLocal?: true }): CallNodeAccess | null {
  return m.node ? { url: m.node, ...(m.nodeToken ? { token: m.nodeToken } : {}), ...(m.nodeLocal ? { local: true } : {}) } : null;
}

/** TASK-103: how long a call window waits for its media and rtc-node sessions to release on the host's `op: "end"`
 *  before it posts `ev: "released"` anyway. Below the host's 1 s `CLOSE_GRACE` (`apps/desktop/src/call.rs`). */
export const RELEASE_MAX_MS = 600;

const noop = () => {};
/** Settles when `p` settles; a rejection counts as done. */
const settledOf = (p: PromiseLike<unknown> | void | null | undefined): Promise<void> => Promise.resolve(p).then(noop, noop);

/** Resolves once every promise in `ps` settled (a rejected close counts as settled; `void`/null/undefined are nothing
 *  to wait for), or after `ms`, whichever comes first. Never rejects. Pure: the timer is cleared when all settle. */
export function releaseWithin(ps: ReadonlyArray<PromiseLike<unknown> | void | null | undefined>, ms: number): Promise<void> {
  const waits = ps.filter((p): p is PromiseLike<unknown> => !!p && typeof (p as PromiseLike<unknown>).then === "function");
  if (waits.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void Promise.all(waits.map(settledOf)).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const errorEvent = (e: unknown) => {
  const err = e as Partial<Error> | null;
  return { code: err?.name || "Error", message: err?.message || String(e) };
};

/** A dual caller's legs, from the host's `open` (`backend` = the WebRTC leg, `also` = the libp2p leg). */
export function createCallLegs(open: WindowOpen, deps: CallLegsDeps) {
  const media: CallMediaKind = open.media;
  /** "pending": a libp2p window leg waiting for the host's `node`. */
  const legs: Partial<Record<CallTransport, CallMedia | "host" | "pending">> = {};
  let chosen: CallTransport | null = null;
  let closed = false;
  let muted = false;
  let cameraOff = false;
  /** TASK-099: a choice made in the window before the accept (null: none; the factories' own applies). */
  let devices: CallDevices | null = null;

  /** Before the choice a leg's failure is its own (`error` with `transport`, the page drops it); after, only the chosen
   *  leg reaches the window. */
  function legDeps(t: CallTransport): CallMediaDeps {
    return {
      onState(state) {
        if (chosen === t) deps.media.onState(state);
        else if (!chosen && state === "failed") fail(t, new Error("The connection failed"));
      },
      onRemoteStream(stream) {
        if (chosen === t) deps.media.onRemoteStream(stream);
      },
      onDeviceFallback(kind) {
        if (chosen === t) deps.media.onDeviceFallback?.(kind);
      },
    };
  }

  function fail(t: CallTransport, e: unknown) {
    const leg = legs[t];
    if (!leg || chosen || closed) return;
    if (typeof leg === "object") void leg.close();
    delete legs[t];
    deps.post({ ev: "error", ...errorEvent(e), transport: t });
  }

  function prepare(t: CallTransport, m: CallMedia) {
    legs[t] = m;
    m.prepare(media).then(
      (d) => {
        if (legs[t] === m && !closed) deps.post({ ev: "offer", transport: t, ...d });
      },
      (e) => {
        if (legs[t] === m) fail(t, e);
      },
    );
  }

  function drop(t: CallTransport) {
    const leg = legs[t];
    if (!leg || chosen === t) return;
    if (typeof leg === "object") void leg.close(); // a loser: not waited for
    delete legs[t];
  }

  const current = (): ChosenLeg | null => {
    const leg = chosen ? legs[chosen] : undefined;
    return leg && leg !== "pending" ? leg : null;
  };

  return {
    /** Prepares the window legs (each posts `offer` with its `transport`); host legs are the host's. */
    start(): void {
      if (open.hostMedia || open.backend === "rust") legs.webrtc = "host";
      else prepare("webrtc", deps.webrtc(legDeps("webrtc")));
      const also = open.also;
      if (!also) return;
      const access = nodeAccess(also);
      if (also.hostMedia) legs.libp2p = "host";
      else if (access) prepare("libp2p", deps.libp2p(access, legDeps("libp2p")));
      else legs.libp2p = "pending";
    },
    /** The host's `op: "node"`: rtc-node is ready for the libp2p window leg. */
    node(m: { node?: string; nodeToken?: string; nodeLocal?: true }): void {
      const access = nodeAccess(m);
      if (legs.libp2p !== "pending" || chosen || closed || !access) return;
      prepare("libp2p", deps.libp2p(access, legDeps("libp2p")));
    },
    /** The host's `op: "drop"`: that leg is out (its offer came too late, or it failed). */
    drop,
    /** The host's `answer` with `transport`: the others close; the chosen one gets the stored toggles, then the answer
     *  (and opens its devices). "host": the host carries it, the window shows controls only. */
    async answer(t: CallTransport, answer: CallDescription & { media?: CallMediaKind }): Promise<ChosenLeg> {
      const leg = legs[t];
      if (chosen || closed || !leg || leg === "pending") throw new Error("The call has no answer");
      chosen = t;
      for (const other of Object.keys(legs) as CallTransport[]) drop(other);
      if (leg === "host") {
        if (muted) deps.post({ ev: "mute", on: true });
        return "host";
      }
      leg.setMuted(muted);
      leg.setCameraOff(cameraOff);
      if (devices) void leg.setDevices(devices); // before capture: stored, `accept` opens it
      await leg.accept(answer);
      return leg;
    },
    /** Kept until the choice, then applied to the chosen leg (or told to the host for a host leg). */
    setMuted(on: boolean): void {
      muted = on;
      const leg = current();
      if (leg === "host") deps.post({ ev: "mute", on });
      else leg?.setMuted(on);
    },
    setCameraOff(on: boolean): void {
      cameraOff = on;
      const leg = current();
      if (leg && leg !== "host") leg.setCameraOff(on);
    },
    /** TASK-099: kept until the choice, then applied to the chosen window leg (switching live devices). A host leg's
     *  native part is the host's: the window posts `ev: "devices"` itself. */
    setDevices(d: CallDevices): Promise<void> {
      devices = d;
      const leg = current();
      return leg && leg !== "host" ? leg.setDevices(d) : Promise.resolve();
    },
    /** The chosen transport, null before the accept. */
    get chosen(): CallTransport | null {
      return chosen;
    },
    /** The chosen leg's media ("host" when the host carries it), null before the accept. */
    get current(): ChosenLeg | null {
      return current();
    },
    /** The legs still there, chosen or not (for tests and the debug line). */
    get transports(): CallTransport[] {
      return Object.keys(legs) as CallTransport[];
    },
    /** Hang up: every window leg closes and releases what it holds. Resolves once every leg's close settled (a failed
     *  one counts as done; nothing in the window: at once); never rejects. Host legs are the host's. */
    closeAll(): Promise<void> {
      closed = true;
      const closes: Promise<void>[] = [];
      for (const leg of Object.values(legs)) if (typeof leg === "object") closes.push(leg.close());
      for (const t of Object.keys(legs) as CallTransport[]) delete legs[t];
      return Promise.all(closes.map(settledOf)).then(noop);
    },
  };
}

export type CallLegs = ReturnType<typeof createCallLegs>;

/** The callee's "Enable … and answer" (`open.enable`): the click tells the host (and through it the page, which turns
 *  the switch on), then answers on this backend: the host's media (`rust`, native libp2p) -> "host" at once, the host
 *  starts it; webview -> answers now; libp2p in the window -> waits for the host's `node` (rtc-node may download first). */
export function createEnableCallee(open: WindowOpen, deps: CallLegsDeps) {
  let rtc: CallMedia | null = null;
  let waiting: { resolve(leg: ChosenLeg): void; reject(e: unknown): void } | null = null;
  let clicked = false;
  let closed = false;
  let muted = false;
  let cameraOff = false;
  let devices: CallDevices | null = null;
  const host = !!open.hostMedia || open.backend === "rust";

  async function answer(m: CallMedia, offer: CallDescription): Promise<ChosenLeg> {
    rtc = m;
    m.setMuted(muted);
    m.setCameraOff(cameraOff);
    if (devices) void m.setDevices(devices); // before capture: stored, `answer` opens it
    const d = await m.answer(open.media, offer);
    if (closed) throw new Error("The call has ended");
    deps.post({ ev: "answer", ...d });
    return m;
  }

  return {
    /** The transport being turned on. */
    transport: open.enable ?? (open.backend === "libp2p" ? "libp2p" : "webrtc"),
    /** The user's click. Resolves with the media once answered ("host": controls only). */
    enable(): Promise<ChosenLeg> {
      if (clicked || closed) return Promise.reject(new Error("The call has ended"));
      clicked = true;
      deps.post({ ev: "enable" });
      if (host) {
        if (muted) deps.post({ ev: "mute", on: true });
        return Promise.resolve("host");
      }
      if (open.backend !== "libp2p") return answer(deps.webrtc(deps.media), { sdp: open.offer });
      const access = nodeAccess(open);
      if (access) return answer(deps.libp2p(access, deps.media), { p2p: open.p2p });
      return new Promise((resolve, reject) => void (waiting = { resolve, reject }));
    },
    /** The host's `op: "node"` after the click: rtc-node is ready, answer with it. */
    node(m: { node?: string; nodeToken?: string; nodeLocal?: true }): void {
      const access = nodeAccess(m);
      const w = waiting;
      if (!w || closed || !access) return;
      waiting = null;
      answer(deps.libp2p(access, deps.media), { p2p: open.p2p }).then(w.resolve, w.reject);
    },
    setMuted(on: boolean): void {
      muted = on;
      if (rtc) rtc.setMuted(on);
      else if (host && clicked) deps.post({ ev: "mute", on });
    },
    setCameraOff(on: boolean): void {
      cameraOff = on;
      rtc?.setCameraOff(on);
    },
    /** TASK-099: kept until the media is made, then applied (live switch after the answer). Host media: the window
     *  posts `ev: "devices"` itself. */
    setDevices(d: CallDevices): Promise<void> {
      devices = d;
      return rtc ? rtc.setDevices(d) : Promise.resolve();
    },
    /** The window's media once made (null for host media and before the answer). */
    get media(): CallMedia | null {
      return rtc;
    },
    /** Hang up. Resolves once the media's close settled (no media: at once); never rejects. */
    close(): Promise<void> {
      closed = true;
      const done = rtc?.close();
      waiting?.reject(new Error("The call has ended"));
      waiting = null;
      return settledOf(done);
    },
  };
}

export type EnableCallee = ReturnType<typeof createEnableCallee>;

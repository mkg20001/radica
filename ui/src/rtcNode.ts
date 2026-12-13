// A client for rtc-node's WebSocket protocol, version 3 (libp2p-rtc's PROTOCOL.md), ported from spore's rtcNode.ts:
// only what Radica needs (hello with a grant, register, open, live send, reset, status, graph). Runs in the call window;
// the node is the native app's built-in sidecar (its `--token` admits us) or the user's local node (which may ask them
// to approve Radica on its `ui` page first).
//
//   const node = await RtcNode.connect("ws://127.0.0.1:7700/v3", { token, onPermission: (ui) => open(ui) });
//   await node.register("/radica/call/audio/1", (channel) => …, { framing: "live" });
//   const channel = await node.open(peerId, "/radica/call/audio/1", { hint, framing: "live" });

/** The URL path and WebSocket subprotocol of protocol version 3. */
export const RTC_SUBPROTOCOL = "libp2p-rtc.v3";
/** The protocol prefix Radica asks a node for; every call channel is under it. */
export const RTC_PROTOCOL_PREFIX = "/radica/";
export const RTC_APP_NAME = "Radica";

/** How a channel's messages travel (PROTOCOL.md, *Model*): `messages` (default) waits for the peer; `live` never waits,
 *  the node dropping our oldest unsent messages while the peer is behind (it gets a `gap` event); `raw` is bytes. */
export type Framing = "messages" | "live" | "raw";

export interface RtcConnectOptions {
  /** The built-in node's `--token`, or the grant token an earlier approval gave us. */
  token?: string;
  /** Ask for `status`, `graph` and `node` events (host sessions); the call window does not. */
  statusScope?: boolean;
  /** Without a (valid) token, the node asks its user: show them `ui`, the node's approval page. `connect` resolves once
   *  they allowed Radica. Unset, a challenge is an error. */
  onPermission?(ui: string): void;
}

/** The hello request of contract 6 (TASK-092), without its `id`. */
export function helloParams(token: string | undefined, statusScope: boolean): Record<string, unknown> {
  return {
    version: 3,
    regular: { tor: true },
    app: RTC_APP_NAME,
    scopes: { protocols: [RTC_PROTOCOL_PREFIX], status: statusScope },
    auth: token ? { token } : null,
  };
}

export interface ChannelError {
  code: string;
  message: string;
}

export class RtcError extends Error {
  readonly code: string;
  constructor({ code, message }: { code?: string; message?: string }) {
    super(`rtc-node: ${message ?? code ?? "error"}`);
    this.code = code ?? "internal";
  }
}

type Identity = { peerId: string; hint: string };
type HelloReply = {
  regular?: Identity | null;
  token?: string;
  challenge?: { ui?: string };
  rejected?: string;
};

/**
 * A channel to one peer. Events: `message` (detail: Uint8Array), `gap` (detail: how many messages the peer's node
 * dropped on its `live` channel), `eof`, `stalled`, `resumed`, `closed` (detail: null or {code, message}).
 */
export class RtcChannel extends EventTarget {
  readonly id: number;
  readonly peer: string;
  readonly protocol: string;
  credit = 0;
  closed = false;
  private readonly node: RtcNode;

  constructor(node: RtcNode, id: number, peer: string, protocol: string) {
    super();
    this.node = node;
    this.id = id;
    this.peer = peer;
    this.protocol = protocol;
  }

  /** Sends if the node gave us credit; false when not, and the caller drops it (live media). */
  send(data: Uint8Array): boolean {
    if (this.closed || this.credit === 0) return false;
    const frame = new Uint8Array(4 + data.byteLength);
    new DataView(frame.buffer).setUint32(0, this.id);
    frame.set(data, 4);
    this.credit--;
    this.node.sendFrame(frame);
    return true;
  }

  reset(): void {
    if (!this.closed) this.node.request("reset", { ch: this.id }).catch(() => {});
  }
}

type Pending = { resolve(value: any): void; reject(err: Error): void; map?: (ok: any) => unknown };

/** Events: `close` (the socket to the node is gone), `hint` (detail: our new hint), `node` (detail: a node event, only
 *  with the status scope). */
export class RtcNode extends EventTarget {
  peerId = "";
  hint = "";
  closed = false;
  /** A token the node gave us after an approval: keep it for the next `connect`. */
  token: string | null = null;
  /** The token we connected with was refused (unknown, revoked, another origin): forget it. */
  tokenRejected = false;
  private ws!: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly channels = new Map<number, RtcChannel>();
  private readonly handlers = new Map<string, (channel: RtcChannel) => void>();
  private granted: { resolve(msg: any): void; reject(err: Error): void } | null = null;
  private closing: Promise<void> | null = null;

  /** Connects to `url` (`ws://…/v3`) and says hello, authorized by `options.token`. */
  static async connect(url: string, options: RtcConnectOptions = {}): Promise<RtcNode> {
    const node = new RtcNode();
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, RTC_SUBPROTOCOL);
      ws.binaryType = "arraybuffer";
      node.ws = ws;
      ws.onopen = () => resolve();
      // a refused handshake may fire only `error`
      ws.onerror = () => reject(new Error("Cannot reach rtc-node"));
      ws.onclose = () => {
        reject(new Error("Cannot reach rtc-node"));
        node.gone();
      };
      ws.onmessage = (e) => node.onMessage(e.data);
    });
    try {
      await node.hello(options);
    } catch (e) {
      void node.close();
      throw e;
    }
    return node;
  }

  private async hello({ token, statusScope = false, onPermission }: RtcConnectOptions): Promise<void> {
    let reply = await this.request<HelloReply>("hello", helloParams(token, statusScope));
    if (reply.challenge) {
      this.tokenRejected = reply.rejected !== undefined;
      const ui = reply.challenge.ui;
      if (!onPermission || typeof ui !== "string")
        throw new Error(`rtc-node did not accept Radica's token${reply.rejected ? ` (${reply.rejected})` : ""}`);
      const answer = await new Promise<{ token?: string; hello?: HelloReply }>((ok, fail) => {
        this.granted = { resolve: ok, reject: fail };
        onPermission(ui);
      });
      if (typeof answer.token === "string") this.token = answer.token;
      reply = answer.hello ?? {};
    } else if (typeof reply.token === "string") {
      this.token = reply.token;
    }
    const ours = reply.regular;
    if (!ours || typeof ours.peerId !== "string") throw new Error("rtc-node gave this session no identity");
    this.peerId = ours.peerId;
    this.hint = typeof ours.hint === "string" ? ours.hint : "";
  }

  /** Closes the socket to the node. Resolves once it is closed (the `close` event, after every channel closed), at
   *  once when it already is; never rejects (TASK-103: the call window waits for it before the host destroys it). */
  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.closing) {
      this.closing = new Promise<void>((resolve) => this.addEventListener("close", () => resolve(), { once: true }));
      try {
        this.ws.close();
      } catch {
        // no close event will follow: nothing left to wait for
        this.closing = Promise.resolve();
      }
    }
    return this.closing;
  }

  sendFrame(frame: Uint8Array): void {
    this.ws.send(frame as Uint8Array<ArrayBuffer>);
  }

  /** `map` runs on the reply as it arrives, before any later message is handled. */
  request<T = unknown>(op: string, params: Record<string, unknown> = {}, map?: (ok: any) => T): Promise<T> {
    if (this.closed) return Promise.reject(new Error("The connection to rtc-node closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, map });
      this.ws.send(JSON.stringify({ id, op, ...params }));
    });
  }

  /** Accepts channels peers open on `protocol`; `onChannel` gets each one. `framing` is how we send on them. */
  async register(protocol: string, onChannel: (channel: RtcChannel) => void, { framing }: { framing?: Framing } = {}): Promise<void> {
    this.handlers.set(protocol, onChannel);
    await this.request("register", { protocol, ...(framing ? { framing } : {}) });
  }

  /** Opens a channel to `peer`; `hint` speeds that up, `framing` is how we send on it. */
  open(peer: string, protocol: string, { hint, framing }: { hint?: string; framing?: Framing } = {}): Promise<RtcChannel> {
    // created on the reply itself: its credit event can follow before an `await` resumes
    return this.request(
      "open",
      { peer, protocol, ...(hint ? { hint } : {}), ...(framing ? { framing } : {}) },
      ({ ch }) => this.channel(ch, peer, protocol),
    );
  }

  /** The node's `Status` (needs the status scope). */
  status<T = Record<string, unknown>>(): Promise<T> {
    return this.request<T>("status");
  }

  /** The node's connection graph, a standalone SVG document (needs the status scope). */
  async graph(): Promise<string> {
    const ok = await this.request<{ svg?: unknown }>("graph");
    if (typeof ok?.svg !== "string") throw new Error("rtc-node sent no graph");
    return ok.svg;
  }

  private channel(id: number, peer: string, protocol: string): RtcChannel {
    const channel = new RtcChannel(this, id, peer, protocol);
    this.channels.set(id, channel);
    return channel;
  }

  private closeChannel(channel: RtcChannel, error: ChannelError | null): void {
    if (channel.closed) return;
    channel.closed = true;
    this.channels.delete(channel.id);
    channel.dispatchEvent(new CustomEvent("closed", { detail: error }));
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    const err = new Error("The connection to rtc-node closed");
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
    this.granted?.reject(err);
    this.granted = null;
    for (const channel of [...this.channels.values()]) this.closeChannel(channel, { code: "shutdown", message: err.message });
    this.dispatchEvent(new Event("close"));
  }

  private onMessage(data: ArrayBuffer | string): void {
    if (typeof data !== "string") {
      if (data.byteLength < 4) return;
      const channel = this.channels.get(new DataView(data).getUint32(0));
      channel?.dispatchEvent(new CustomEvent("message", { detail: new Uint8Array(data, 4) }));
      return;
    }
    let msg: any;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const waiting = msg.id === undefined ? undefined : this.pending.get(msg.id);
    if (waiting) {
      this.pending.delete(msg.id);
      if (msg.err) waiting.reject(new RtcError(msg.err));
      else waiting.resolve(waiting.map ? waiting.map(msg.ok) : msg.ok);
      return;
    }
    switch (msg.ev) {
      case "auth":
        if (msg.granted === true) this.granted?.resolve(msg);
        else this.granted?.reject(new RtcError({ code: "denied", message: "Radica was not allowed on this rtc-node" }));
        this.granted = null;
        return;
      case "incoming": {
        const channel = this.channel(msg.ch, msg.peer, msg.protocol);
        const handler = this.handlers.get(msg.protocol);
        if (handler) handler(channel);
        else channel.reset();
        return;
      }
      case "hint":
        // only the regular identity's hint (v3 names it in `as`); an onion-only one's is fixed
        if (msg.as !== undefined && msg.as !== "regular") return;
        if (typeof msg.hint !== "string") return;
        this.hint = msg.hint;
        this.dispatchEvent(new CustomEvent("hint", { detail: msg.hint }));
        return;
      case "node":
        this.dispatchEvent(new CustomEvent("node", { detail: msg.event }));
        return;
    }
    const channel = this.channels.get(msg.ch);
    if (!channel) return;
    if (msg.ev === "credit") channel.credit += Number(msg.messages) || 0;
    else if (msg.ev === "gap") channel.dispatchEvent(new CustomEvent("gap", { detail: Number(msg.lost) || 0 }));
    else if (msg.ev === "eof" || msg.ev === "stalled" || msg.ev === "resumed") channel.dispatchEvent(new Event(msg.ev));
    else if (msg.ev === "closed") this.closeChannel(channel, msg.error ?? null);
  }
}

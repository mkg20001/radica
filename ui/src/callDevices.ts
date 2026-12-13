// The camera, microphone and speaker chosen for calls (TASK-099). One choice per kind, kept by the page
// (`radica_call_devices`, `calls.ts`) and sent in every call `open`: the call window applies the webview part (`deviceId`
// exact constraints, `setSinkId`), the host the native part (cpal device by opaque id). A choice joins two **device
// spaces** by its label: `web` is the call window's `deviceId` (hashed per origin and profile), `native` the host's
// opaque id (16 hex of a hash of the cpal name). A chosen device that is gone falls back to the default with a notice and
// stays chosen. Pure apart from the `MediaDevices` handed in: imports only types, so `ui/tests` drives it with fakes.

export type DeviceKind = "audioIn" | "videoIn" | "audioOut";
/** One chosen device (or one option of a list). `label` joins the spaces; `web`: the call window's deviceId;
 *  `native`: the host's opaque id. */
export type DeviceRef = { label: string; web?: string; native?: string };
/** Absent kind = the system default (the behaviour before TASK-099). */
export type CallDevices = Partial<Record<DeviceKind, DeviceRef>>;
export type NativeDevice = { id: string; label: string };
export type NativeDeviceList = { inputs: NativeDevice[]; outputs: NativeDevice[] };
/** Options per kind, as a device menu shows them. */
export type DeviceOptions = Record<DeviceKind, DeviceRef[]>;
export type DeviceSpace = "web" | "native";

export const DEVICE_KINDS: readonly DeviceKind[] = ["videoIn", "audioIn", "audioOut"];
/** The kinds' names as Settings and the call window show them. */
export const DEVICE_KIND_NAMES: Readonly<Record<DeviceKind, string>> = { videoIn: "Camera", audioIn: "Microphone", audioOut: "Speaker" };

const LABEL_MAX = 128;
const WEB_MAX = 256;
/** Chromium's pseudo devices: "Default" is the absent choice already. */
const PSEUDO_IDS = new Set(["default", "communications"]);

const cleanLabel = (x: unknown): string | null => {
  if (typeof x !== "string") return null;
  const s = x.trim();
  return s.length >= 1 && s.length <= LABEL_MAX ? s : null;
};
const isWebId = (x: unknown): x is string => typeof x === "string" && x.length >= 1 && x.length <= WEB_MAX && /^[\x20-\x7e]+$/.test(x);
const isNativeId = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{16}$/.test(x);
const sameLabel = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One `DeviceRef` from untrusted JSON, or null (no usable label). Bad ids are dropped, the label kept. */
function parseRef(x: unknown): DeviceRef | null {
  const r = x as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const label = cleanLabel(r.label);
  if (!label) return null;
  return { label, ...(isWebId(r.web) ? { web: r.web } : {}), ...(isNativeId(r.native) ? { native: r.native } : {}) };
}

/** A `CallDevices` from untrusted JSON (storage, the window's `ev: "devices"`): only the three kinds; `label` 1-128
 *  chars after trim (stored trimmed); `web` 1-256 printable ASCII; `native` exactly 16 lowercase hex. A kind without a
 *  usable label is dropped, a bad id field alone is dropped. Never throws; `{}` for junk. The host's `devices_of`
 *  applies the same limits. */
export function parseCallDevices(x: unknown): CallDevices {
  const d = x as Record<string, unknown> | null;
  const out: CallDevices = {};
  if (!d || typeof d !== "object" || Array.isArray(d)) return out;
  for (const k of DEVICE_KINDS) {
    const ref = Object.prototype.hasOwnProperty.call(d, k) ? parseRef(d[k]) : null;
    if (ref) out[k] = ref;
  }
  return out;
}

/** Whether `d` chooses nothing (every kind the default). */
export const isDefaultDevices = (d: CallDevices): boolean => !DEVICE_KINDS.some((k) => d[k]);

/** The id of `ref` in `space` within `list`: its own id when listed there, else the id of the option with the same label
 *  (trimmed, case-insensitive), else null (use the default, and say so). */
export function resolveDevice(ref: DeviceRef | null | undefined, list: readonly DeviceRef[], space: DeviceSpace): string | null {
  if (!ref) return null;
  const own = ref[space];
  if (own && list.some((o) => o[space] === own)) return own;
  return list.find((o) => o[space] && sameLabel(o.label, ref.label))?.[space] ?? null;
}

/** The menu's options per kind: the webview's (call window `deviceId`s) and the host's native devices joined by label
 *  (trimmed, case-insensitive), each option with the ids it has in either space. Webview order first, then the native
 *  devices no webview option names. Cameras are webview only. Pure. */
export function mergeDeviceLists(web: Partial<Record<DeviceKind, readonly DeviceRef[]>> | null, native: NativeDeviceList | null): DeviceOptions {
  const join = (w: readonly DeviceRef[], n: readonly NativeDevice[]): DeviceRef[] => {
    const out: DeviceRef[] = [];
    for (const o of w) {
      const label = cleanLabel(o.label);
      if (!label || !isWebId(o.web) || out.some((x) => x.web === o.web)) continue;
      out.push({ label, web: o.web });
    }
    for (const d of n) {
      const label = cleanLabel(d.label);
      if (!label || !isNativeId(d.id)) continue;
      const same = out.find((x) => !x.native && sameLabel(x.label, label));
      if (same) same.native = d.id;
      else if (!out.some((x) => x.native === d.id)) out.push({ label, native: d.id });
    }
    return out;
  };
  return {
    videoIn: join(web?.videoIn ?? [], []),
    audioIn: join(web?.audioIn ?? [], native?.inputs ?? []),
    audioOut: join(web?.audioOut ?? [], native?.outputs ?? []),
  };
}

/** `devices` with `kind` set to `option` (a copy of its label and ids, sanitized), or back to the default with null.
 *  A new object; `devices` is not changed. Pure. */
export function chooseDevice(devices: CallDevices, kind: DeviceKind, option: DeviceRef | null): CallDevices {
  const out = parseCallDevices(devices);
  const ref = option ? parseRef(option) : null;
  if (ref) out[kind] = ref;
  else delete out[kind];
  return out;
}

/** Whether two refs name the same device (same ids and label). */
export const sameDevice = (a: DeviceRef | undefined, b: DeviceRef | undefined): boolean =>
  (!a && !b) || (!!a && !!b && a.label === b.label && a.web === b.web && a.native === b.native);

/** One line for Settings: "Camera: Default · Microphone: Mock audio device 2 · Speaker: Default" (the `kinds` asked,
 *  in that order). */
export function deviceSummary(devices: CallDevices, kinds: readonly DeviceKind[] = DEVICE_KINDS): string {
  return kinds.map((k) => `${DEVICE_KIND_NAMES[k]}: ${devices[k]?.label || "Default"}`).join(" · ");
}

/** What `openCapture` and `listWebDevices` need of `navigator.mediaDevices` (a fake in tests). */
export type MediaDevicesLike = {
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>;
  enumerateDevices?(): Promise<readonly { kind: string; deviceId: string; label: string }[]>;
};

type Track = "audio" | "video";
const KIND_OF: Readonly<Record<Track, DeviceKind>> = { audio: "audioIn", video: "videoIn" };
const INFO_KIND: Readonly<Record<DeviceKind, string>> = { audioIn: "audioinput", videoIn: "videoinput", audioOut: "audiooutput" };

async function enumerate(md: MediaDevicesLike): Promise<readonly { kind: string; deviceId: string; label: string }[]> {
  try {
    return typeof md.enumerateDevices === "function" ? ((await md.enumerateDevices()) ?? []) : [];
  } catch {
    return [];
  }
}

/** The error of a device that is not there (unplugged, or an id from another profile). */
const isGone = (e: unknown): boolean => {
  const name = (e as { name?: unknown } | null)?.name;
  return name === "OverconstrainedError" || name === "NotFoundError";
};

/** What to capture: the caller's own constraints per kind (left exactly as given, `false` included), and the choice. */
export type CaptureWant = { audio?: boolean | MediaTrackConstraints; video?: boolean | MediaTrackConstraints; devices?: CallDevices | null };
/** The stream, and the kinds whose chosen device could not be opened (the default was, tell the user). */
export type CaptureResult = { stream: MediaStream; fallback: DeviceKind[] };

/** `getUserMedia` with the chosen devices: per wanted kind with a choice, `deviceId: {exact}` (its `web` id, or the id
 *  of the device listed with its label). When that fails with `OverconstrainedError`/`NotFoundError` it looks again
 *  (the id gone but the label listed under a new id: that one), and otherwise opens that kind's default and names it in
 *  `fallback`. Without a choice the constraints go out exactly as given (no enumeration). Other errors (refused, busy)
 *  reject as before. */
export async function openCapture(md: MediaDevicesLike, want: CaptureWant): Promise<CaptureResult> {
  const { devices, ...base } = want;
  const kinds = (["audio", "video"] as const).filter((k) => base[k] && devices?.[KIND_OF[k]]);
  const ids: Partial<Record<Track, string>> = {};
  const fallback = new Set<DeviceKind>();
  const byLabel = (list: readonly { kind: string; deviceId: string; label: string }[], k: Track): string | null => {
    const label = devices![KIND_OF[k]]!.label;
    const hit = list.find((d) => d.kind === INFO_KIND[KIND_OF[k]] && d.deviceId && !PSEUDO_IDS.has(d.deviceId) && d.label && sameLabel(d.label, label));
    return hit?.deviceId ?? null;
  };
  let listed: readonly { kind: string; deviceId: string; label: string }[] | null = null;
  for (const k of kinds) {
    const ref = devices![KIND_OF[k]]!;
    const id = ref.web ?? byLabel((listed ??= await enumerate(md)), k);
    if (id) ids[k] = id;
    else fallback.add(KIND_OF[k]);
  }
  const constraints = (): MediaStreamConstraints => {
    const c: MediaStreamConstraints = { ...base };
    for (const k of Object.keys(ids) as Track[]) {
      const given = base[k];
      c[k] = { ...(typeof given === "object" ? given : {}), deviceId: { exact: ids[k]! } };
    }
    return c;
  };
  const result = (stream: MediaStream): CaptureResult => ({ stream, fallback: DEVICE_KINDS.filter((k) => fallback.has(k)) });
  const dropAll = () => {
    for (const k of Object.keys(ids) as Track[]) {
      delete ids[k];
      fallback.add(KIND_OF[k]);
    }
  };

  try {
    return result(await md.getUserMedia(constraints()));
  } catch (e) {
    if (!isGone(e) || !Object.keys(ids).length) throw e;
  }
  // a chosen device is gone, or its id changed: look again, by id then by label
  const now = await enumerate(md);
  let changed = false;
  for (const k of Object.keys(ids) as Track[]) {
    if (now.some((d) => d.kind === INFO_KIND[KIND_OF[k]] && d.deviceId === ids[k])) continue;
    const id = byLabel(now, k);
    changed = true;
    if (id && id !== ids[k]) ids[k] = id;
    else {
      delete ids[k];
      fallback.add(KIND_OF[k]);
    }
  }
  if (!changed) dropAll(); // every id still listed (or nothing to tell): the defaults
  try {
    return result(await md.getUserMedia(constraints()));
  } catch (e) {
    if (!isGone(e) || !Object.keys(ids).length) throw e;
  }
  dropAll();
  return result(await md.getUserMedia(constraints()));
}

/** The call window's devices per kind in `kinds`, as options (`label`, `web` = deviceId). Labels show only after a
 *  grant of that kind: for a wanted input kind whose entries are masked it asks once, with one `getUserMedia` of exactly
 *  those kinds, stops the tracks and lists again (a refusal leaves that kind empty). Masked entries and Chromium's
 *  "default"/"communications" pseudo devices are left out. `audiooutput` is listed only when `kinds` has "audioOut" and
 *  `output` is true (`setSinkId` exists: WebView2); it never causes a prompt. Never rejects. */
export async function listWebDevices(
  md: MediaDevicesLike,
  kinds: readonly DeviceKind[],
  { output = false }: { output?: boolean } = {},
): Promise<Partial<Record<DeviceKind, DeviceRef[]>>> {
  let list = await enumerate(md);
  const masked = (k: DeviceKind) => list.some((d) => d.kind === INFO_KIND[k] && !d.label);
  const ask = { audio: kinds.includes("audioIn") && masked("audioIn"), video: kinds.includes("videoIn") && masked("videoIn") };
  if (ask.audio || ask.video) {
    try {
      const c: MediaStreamConstraints = {};
      if (ask.audio) c.audio = true;
      if (ask.video) c.video = true;
      const stream = await md.getUserMedia(c);
      stream.getTracks().forEach((t) => t.stop());
      list = await enumerate(md);
    } catch {
      // refused or no such device: those kinds stay masked, so empty
    }
  }
  const out: Partial<Record<DeviceKind, DeviceRef[]>> = {};
  const wanted = kinds.filter((k) => k !== "audioOut" || output);
  for (const k of wanted) {
    const opts: DeviceRef[] = [];
    for (const d of list) {
      if (d.kind !== INFO_KIND[k] || PSEUDO_IDS.has(d.deviceId) || !isWebId(d.deviceId) || opts.some((o) => o.web === d.deviceId)) continue;
      const label = typeof d.label === "string" ? d.label.trim().slice(0, LABEL_MAX).trim() : "";
      if (label) opts.push({ label, web: d.deviceId });
    }
    out[k] = opts;
  }
  return out;
}

/** The input kinds of `a` and `b` that differ (what a live call must switch). */
export function changedInputs(a: CallDevices, b: CallDevices): ("audioIn" | "videoIn")[] {
  return (["audioIn", "videoIn"] as const).filter((k) => !sameDevice(a[k], b[k]));
}

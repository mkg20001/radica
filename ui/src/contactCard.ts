// Contact card (see CONTEXT.md): my persona key, the key I decrypt with and my name as one line of text
// (`radica:c1:<pubkey>:<enc_pub>:<name>`), handed over in person (paste, QR) so a chat can start with no network: offline
// the other side has no way to read my profile, and without my enc_pub a Viso persona could not open what they send.

export interface ContactCard {
  pubkey: string;
  encPub: string;
  name: string;
}

const PREFIX = "radica:c1:";
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_NAME = 64;
const cardsKey = (me: string) => `radica_contact_cards_${me}`;

export function contactCardText(c: ContactCard): string {
  return `${PREFIX}${c.pubkey}:${c.encPub}:${encodeURIComponent(c.name.slice(0, MAX_NAME))}`;
}

/** A card from pasted or scanned text, or null. */
export function parseContactCard(text: string): ContactCard | null {
  const t = text.trim();
  if (!t.startsWith(PREFIX)) return null;
  const [pubkey = "", encPub = "", rawName = ""] = t.slice(PREFIX.length).split(":");
  if (!HEX64.test(pubkey) || !HEX64.test(encPub)) return null;
  let name = "";
  try {
    name = decodeURIComponent(rawName).slice(0, MAX_NAME);
  } catch {}
  return { pubkey, encPub, name };
}

type Store = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export function readContactCards(store: Store, me: string): Record<string, ContactCard> {
  try {
    const raw = JSON.parse(store.getItem(cardsKey(me)) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

export function saveContactCard(store: Store, me: string, c: ContactCard): void {
  if (!me || c.pubkey === me) return;
  store.setItem(cardsKey(me), JSON.stringify({ ...readContactCards(store, me), [c.pubkey]: c }));
}

/** My card as a QR code (an SVG string), black on white so any camera reads it. */
export async function contactCardQrSvg(c: ContactCard): Promise<string> {
  const { renderSVG } = await import("uqr");
  return renderSVG(contactCardText(c), { ecc: "M", border: 2 });
}

/** The text of the first QR code in a photo, or null. Big photos are scaled down first: a phone camera's 12 MP is slow. */
export async function readQrFromImage(file: Blob): Promise<string | null> {
  const { default: jsQR } = await import("jsqr");
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const ctx = Object.assign(document.createElement("canvas"), { width: w, height: h }).getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data ?? null;
}

/** True when the browser allows live `getUserMedia` camera streaming (false inside Freenet's opaque-origin shell iframe). */
export function canLiveQrScan(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!window.isSecureContext) return false;
  if (typeof window.origin === "string" && window.origin === "null") return false;
  return Boolean(navigator.mediaDevices?.getUserMedia);
}

/** Open the rear camera on `videoEl` and scan live frames with `BarcodeDetector` (or lazy `jsqr` fallback) until a QR code is decoded or stopped. */
export async function startLiveQrScan(
  videoEl: HTMLVideoElement,
  opts: { onCode: (text: string) => void; onError?: (err: unknown) => void; intervalMs?: number },
): Promise<{ stop: () => void }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Live camera access is unavailable in this environment");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false,
    });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }

  let stopped = false;
  let timer = 0;
  let busy = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) window.clearInterval(timer);
    timer = 0;
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {}
    }
    try {
      videoEl.srcObject = null;
    } catch {}
  };

  videoEl.srcObject = stream;
  videoEl.playsInline = true;
  videoEl.muted = true;
  await videoEl.play().catch(() => {});

  type QrDetector = { detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>> };
  let detector: QrDetector | null = null;
  const DetectorCtor = (globalThis as { BarcodeDetector?: new (opts: { formats: string[] }) => QrDetector }).BarcodeDetector;
  if (typeof DetectorCtor === "function") {
    try {
      detector = new DetectorCtor({ formats: ["qr_code"] });
    } catch {
      detector = null;
    }
  }

  let jsQrFn: ((data: Uint8ClampedArray, w: number, h: number) => { data: string } | null) | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;

  const scanFrame = async () => {
    if (stopped || busy) return;
    if (videoEl.readyState < 2 || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return;
    busy = true;
    try {
      let decoded: string | null = null;
      if (detector) {
        const codes = await detector.detect(videoEl);
        decoded = codes.find((c) => typeof c.rawValue === "string" && c.rawValue.trim())?.rawValue ?? null;
      } else {
        if (!jsQrFn) {
          const mod = await import("jsqr");
          jsQrFn = mod.default;
        }
        const scale = Math.min(1, 640 / Math.max(videoEl.videoWidth, videoEl.videoHeight));
        const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
        const h = Math.max(1, Math.round(videoEl.videoHeight * scale));
        if (!canvas) {
          canvas = document.createElement("canvas");
          ctx = canvas.getContext("2d", { willReadFrequently: true });
        }
        if (canvas && ctx) {
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          ctx.drawImage(videoEl, 0, 0, w, h);
          const imgData = ctx.getImageData(0, 0, w, h);
          decoded = jsQrFn(imgData.data, w, h)?.data ?? null;
        }
      }
      if (!stopped && decoded) {
        stop();
        opts.onCode(decoded);
      }
    } catch (err) {
      if (!stopped) opts.onError?.(err);
    } finally {
      busy = false;
    }
  };

  timer = window.setInterval(() => {
    void scanFrame();
  }, opts.intervalMs ?? 180);

  return { stop };
}

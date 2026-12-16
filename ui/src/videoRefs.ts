// The video a post points to. No imports, so the archive (Node, no `freenet-blob`) can read it.

export function videoRef(uri?: string): { hash: string; keyHex: string; posterHash?: string } | null {
  const m = /^radica-video:([0-9a-f]{64}):([0-9a-f]{64})(?::([0-9a-f]{64}))?$/.exec(uri ?? "");
  return m ? { hash: m[1], keyHex: m[2], ...(m[3] ? { posterHash: m[3] } : {}) } : null;
}

const VIDEO_BLOB_RE = /(?:^|\s)radica-video-blob:([0-9a-f]{64})(?:\|(\d+))?(?=\s|$)/i;

export interface BlobVideoRef {
  hash: string;
  durationSec?: number;
}

/**
 * Legacy, moderation only: extract a `radica-video-blob:<64-hex-hash>[|<durationSec>]` reference from a post caption.
 * Nothing publishes or plays that token any more (TASK-121); `postMediaHash` still reads it so a report of that hash
 * keeps hiding any post that carries it.
 */
export function parseBlobVideoRef(caption?: string): BlobVideoRef | null {
  if (!caption) return null;
  const m = VIDEO_BLOB_RE.exec(caption);
  if (!m) return null;
  const durationSec = m[2] ? Number(m[2]) : undefined;
  return {
    hash: m[1].toLowerCase(),
    ...(durationSec && Number.isFinite(durationSec) && durationSec > 0 ? { durationSec } : {}),
  };
}

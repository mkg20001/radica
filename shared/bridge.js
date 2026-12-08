// Pure, zero-dependency Matrix <-> Radica relay mapping (TASK-026). Shared by `bridge-matrix/` and `ui/src/bridge.ts`.
// No IO: callers fetch events, resolve display names and sign/append entries.

export const RELAY_NET = "matrix";
export const RELAY_TAG = "[Matrix]";
export const BRIDGE_CONTENT_KEY = "org.radica.bridge";
export const MAX_NAME = 64;
export const MAX_TEXT = 4000;

// C0/C1 controls, zero-width and bidi override/isolate chars: they let a name fake a line break or reorder the prefix.
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
// Same set minus \n and \t, for message bodies.
const TEXT_CTRL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const MEDIA_TAG_RE = /\[radica-cm1:[^\]]*\]/gi;
const RELAY_RE = /^\[(Matrix|Telegram)\] ([^\[\]:\n]{1,64}): ([\s\S]*)$/;
const MEDIA_KIND = { "m.image": "image", "m.file": "file", "m.video": "video", "m.audio": "audio" };

/** Display name safe for a relay prefix: no controls/invisibles, no `[`, `]`, `:`, single spaces, max 64 code points. */
export function cleanName(name) {
  const s = String(name ?? "")
    .replace(INVISIBLE_RE, " ")
    .replace(/[\[\]:]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(s).slice(0, MAX_NAME).join("").trim();
}

/** Message body: drop controls/invisibles (keep newlines and tabs), CRLF -> LF, max 4000 code points. */
export function cleanText(text) {
  const s = String(text ?? "").replace(/\r\n?/g, "\n").replace(TEXT_CTRL_RE, "");
  return Array.from(s).slice(0, MAX_TEXT).join("");
}

/** Strip a Matrix reply fallback: leading `> ` quote lines and the blank line after them. */
export function stripReplyFallback(body) {
  const lines = String(body ?? "").split("\n");
  let i = 0;
  while (i < lines.length && lines[i].startsWith(">")) i++;
  if (i === 0) return lines.join("\n");
  if (i < lines.length && lines[i] === "") i++;
  return lines.slice(i).join("\n");
}

/** `<tag> <name>: <text>` (`[Matrix]` or `[Telegram]`), the plaintext a bridge posts into the Radica room. */
export function relayText(name, text, tag = RELAY_TAG) {
  return `${tag} ${cleanName(name) || "unknown"}: ${cleanText(text)}`;
}

/**
 * Parse a relay line into `{net, name, text}`, or null. Callers MUST apply it only when the sender
 * is a bridge of the room (`room.bridges`), otherwise any member could pose as a bridged user.
 */
export function parseRelay(text) {
  const m = RELAY_RE.exec(String(text ?? ""));
  if (!m || cleanName(m[2]) !== m[2]) return null;
  return { net: m[1].toLowerCase(), name: m[2], text: m[3] };
}

/** Localpart of a Matrix user id (`@alice:example.org` -> `alice`). */
export function mxidLocalpart(mxid) {
  const s = String(mxid ?? "");
  const m = /^@([^:]+)/.exec(s);
  return m ? m[1] : s;
}

/**
 * Matrix timeline event -> Radica relay plaintext, or null when it must not be relayed:
 * not `m.room.message`, sent by the bot itself, carrying `org.radica.bridge` (loop guard),
 * `m.notice`, an edit, redacted/empty. Non-text msgtypes become a "sent a/an <kind> (not bridged)" line.
 */
export function matrixToRadica(event, botMxid, displayName) {
  if (!event || event.type !== "m.room.message") return null;
  if (botMxid && event.sender === botMxid) return null;
  const c = event.content;
  if (!c || typeof c !== "object" || c[BRIDGE_CONTENT_KEY]) return null;
  if (c["m.relates_to"]?.rel_type === "m.replace" || c["m.new_content"]) return null;
  const name = cleanName(displayName) || cleanName(mxidLocalpart(event.sender)) || "unknown";
  const kind = MEDIA_KIND[c.msgtype];
  if (kind) return relayText(name, `sent ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} (not bridged)`);
  if (c.msgtype !== "m.text" && c.msgtype !== "m.emote") return null; // m.notice, unknown types
  if (typeof c.body !== "string") return null;
  const body = stripReplyFallback(c.body).trim();
  if (!body) return null;
  return relayText(name, c.msgtype === "m.emote" ? `* ${body}` : body);
}

/**
 * Radica plaintext room message -> Matrix send request `{txnId, content}`, or null when empty.
 * `msg = {id, sender, text}`; `name` is the verified profile name (falls back to the first 8 hex of the key).
 * `txnId = msg.id` so a retried send is deduplicated by the homeserver.
 */
export function radicaToMatrix(msg, name, roomId) {
  if (!msg || typeof msg.id !== "string" || !msg.id) return null;
  const text = cleanText(String(msg.text ?? "").replace(MEDIA_TAG_RE, "[media, open in Radica]")).trim();
  if (!text) return null;
  const who = cleanName(name) || String(msg.sender ?? "").slice(0, 8) || "unknown";
  return {
    txnId: msg.id,
    content: { msgtype: "m.text", body: `${who}: ${text}`, [BRIDGE_CONTENT_KEY]: { room: roomId, msg_id: msg.id } },
  };
}

/** True when `sender` is a bridge of the room: its lines are never relayed as a member's own (see `crossRelay`). */
export function skipOutbound(sender, bridges) {
  if (!bridges || typeof sender !== "string") return false;
  const s = sender.toLowerCase();
  return Object.keys(bridges).some((k) => k.toLowerCase() === s);
}

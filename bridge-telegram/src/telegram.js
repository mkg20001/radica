// Telegram side of the bridge (tasks/071-telegram-bridge.md): env config and a Bot API client (native fetch) with the
// five methods `createBridge` calls. `sync` answers in Matrix /sync shape, so consent, queue, loop guard and state are shared.
// The bot token is part of every API URL: no URL and no fetch error message ever leaves this file.
import { join } from "node:path";
import { parseBridgeRooms, positiveInt, sharedConfig } from "../../bridge-matrix/src/config.js";
import { relayText } from "../../shared/bridge.js";

const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_RE = /^\d+:[A-Za-z0-9_-]+$/;
const CHAT_ID = /^-\d+$/;

/** Env -> config, or one Error listing every problem. `botToken` is non-enumerable. BRIDGE_* and MATRIX_* are ignored. */
export function loadTelegramConfig(env = process.env) {
  const errors = [];
  const token = (env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) errors.push("TELEGRAM_BOT_TOKEN is required (from @BotFather)");
  else if (!TOKEN_RE.test(token)) errors.push("TELEGRAM_BOT_TOKEN is not a bot token (<digits>:<letters>)");

  const { rooms, errors: roomErrors } = parseBridgeRooms(env.TELEGRAM_ROOMS, "TELEGRAM_ROOMS", CHAT_ID, "a Telegram group chat id (a negative number)");
  // a token pasted into TELEGRAM_ROOMS by mistake must not be echoed
  const warnings = roomErrors.map((e) => `${token ? e.replaceAll(token, "***") : e}, pair ignored`);
  if (!Object.keys(rooms).length) warnings.push("TELEGRAM_ROOMS is empty: nothing is bridged");

  const shared = sharedConfig(env, errors);
  const config = {
    rooms,
    ...shared,
    keyFile: join(shared.dataDir, "bridge.key"),
    matrixMaxPerMin: positiveInt(env, "TELEGRAM_MAX_PER_MIN", 20, errors), // name used by the shared loop: Radica -> remote
    warnings,
  };
  if (errors.length) throw new Error(`Invalid bridge config:\n- ${errors.join("\n- ")}`);
  Object.defineProperty(config, "botToken", { value: token, enumerable: false });
  return config;
}

export class TelegramError extends Error {
  constructor(method, status, description) {
    super(`Telegram ${method} ${status || "failed"}: ${description || ""}`);
    this.status = status;
    this.description = description;
  }
}

export function telegramHint(err) {
  if (err?.status === 401 || err?.status === 404) return "TELEGRAM_BOT_TOKEN is wrong or was revoked";
  if (err?.status === 409) return "another process polls this bot, or a webhook is set";
  return "";
}

const senderName = (m) =>
  m.sender_chat?.title || [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username || "";

/** getUpdates result -> Matrix-shaped `{join, leave}`. Only text messages become events. */
export function updatesToRooms(updates, log = () => {}) {
  const join = {};
  const leave = {};
  for (const u of updates) {
    const m = u.message;
    const member = u.my_chat_member;
    if (member && ["left", "kicked"].includes(member.new_chat_member?.status)) leave[String(member.chat.id)] = {};
    if (!m?.chat) continue;
    const chat = String(m.chat.id);
    if (m.migrate_to_chat_id) {
      log(`[bridge] Telegram group ${chat} became a supergroup with id ${m.migrate_to_chat_id}: update TELEGRAM_ROOMS`);
      leave[chat] = {};
    }
    if (typeof m.text !== "string") continue;
    const sender = String(m.sender_chat?.id ?? m.from?.id ?? "");
    const room = (join[chat] ??= { state: { events: [] }, timeline: { events: [] } });
    room.state.events.push({ type: "m.room.member", state_key: sender, content: { displayname: senderName(m) } });
    room.timeline.events.push({
      type: "m.room.message",
      sender,
      event_id: `${chat}:${m.message_id}`,
      origin_server_ts: m.date * 1000,
      content: { msgtype: "m.text", body: m.text },
    });
  }
  return { join, leave };
}

/** What `createBridge` needs to know about Telegram. No Matrix reply stripping: a leading `>` is real text. */
export const TELEGRAM_NET = {
  label: "Telegram",
  toRadica(event, botId, name) {
    if (!event || event.sender === botId) return null;
    const body = String(event.content?.body ?? "").trim();
    return body ? relayText(name, body, "[Telegram]") : null;
  },
  announcement:
    "🌉 This group is bridged to Telegram. The bridge reads messages in clear and posts them to a Telegram group, where Telegram can read them; remove the bridge member to stop it.",
  hint: telegramHint,
  warnOwn: false,
};

/** @param {{token: string, fetch?: typeof fetch, sleep?: (ms:number)=>Promise<void>, log?: (...a:any[])=>void}} opts */
export function createTelegramClient({ token, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const scrub = (s) => String(s ?? "").replaceAll(token, "***");

  async function call(method, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    let res, json;
    try {
      res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
      json = await res.json().catch(() => ({}));
    } catch (e) {
      throw new TelegramError(method, 0, scrub(e?.name)); // never e.message: it can carry the URL
    }
    if (res.ok && json?.ok) return json.result;
    const wait = json?.parameters?.retry_after;
    if (res.status === 429 && wait > 0) {
      log(`[bridge] Telegram ${method}: rate limited, waiting ${wait} s`);
      await sleep(wait * 1000);
    }
    throw new TelegramError(method, res.status, scrub(json?.description));
  }

  return {
    async whoami() {
      const me = await call("getMe");
      if (me.can_read_all_group_messages === false) {
        log("[bridge] warning: privacy mode is on, the bot only sees all messages if it is a group admin (@BotFather /setprivacy -> Disable, then re-add the bot)");
      }
      return { user_id: String(me.id) };
    },
    join: async (chatId) => String((await call("getChat", { chat_id: chatId })).id),
    isEncrypted: async () => false,
    /** `since` = next update_id; `timeout` in ms. Without `since` (first start) only the position is taken: no backfill. */
    async sync({ since, timeout = 0 } = {}) {
      const secs = Math.ceil(timeout / 1000);
      const updates = await call(
        "getUpdates",
        { offset: since ? Number(since) : -1, timeout: secs, allowed_updates: ["message", "my_chat_member"] },
        secs * 1000 + REQUEST_TIMEOUT_MS,
      );
      const next_batch = updates.length ? String(updates.at(-1).update_id + 1) : since || "0";
      return { next_batch, rooms: since ? updatesToRooms(updates, log) : {} };
    },
    /** Plain text, no parse_mode. Telegram has no transaction id: `_txnId` and `_extra` are unused. */
    sendText: async (chatId, _txnId, body, _extra) => String((await call("sendMessage", { chat_id: chatId, text: body })).message_id),
  };
}

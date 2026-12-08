// Unified Private Rooms lifecycle manager (native E2EE AES-GCM/X25519; River rooms survive only as local archives):
// creation, invite links, key decryption, moderator kicks + key rotation, The Gardener membership, and delegate backup/restore.

import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { roomJoinProofMessage } from "../../shared/protocol.js";
import { seedReadMark } from "./conversationState.ts";
import {
  bytesToHex,
  decryptRoomKeyFromPeer,
  decryptWithSymmetricKey,
  encryptRoomKeyForPeer,
  encryptWithSymmetricKey,
  formatChatMessageSignatureMessage,
  generateRoomKey,
  hexToBytes,
} from "./crypto.ts";
import { foldChatHides, foldRoom, hasLeftRoom, roomJoiners, roomJoinProofs, type LogEntry } from "./logfold.ts";
import { buildPrivateRoomInviteLink, createNativeRoomDescriptor, filterChannelMessages } from "./nativeRooms.ts";
import { blake3 } from "@noble/hashes/blake3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  AI_REPORTERS,
  RADICA_MAINTAINER,
  type ChatMessage,
  type NotificationItem,
  type PrivateRoom,
  type UserIdentity,
} from "./types.ts";

const ROOMS_STORAGE_KEY = "freenet_private_rooms";
const RIVER_RETIRED = "River rooms are retired: this one is a read-only archive. Its owner can migrate it to a native room.";
/** Group description cap (plaintext chars), checked on write and on read. */
export const ROOM_DESCRIPTION_MAX = 500;

/** The River owner key of room `roomId` made by the holder of `identitySk` (how River rooms were keyed). */
const riverOwnerVk = (identitySk: Uint8Array, roomId: string): string =>
  bytesToHex(ed25519.getPublicKey(blake3(new TextEncoder().encode(`radica/river-room-owner/v1:${roomId}`), { key: identitySk })));

/**
 * The room list to back up on the node: rooms I am in here, plus every room the backup holds that this page
 * has not loaded yet. Page storage starts empty each session, so saving only local rooms would wipe unrestored rooms.
 */
export function mergeRoomBackup(local: PrivateRoom[], saved: PrivateRoom[], me: string): PrivateRoom[] {
  const here = new Set(local.map((r) => r?.id));
  return [...local.filter((r) => r?.members?.includes(me)), ...saved.filter((r) => r?.id && !here.has(r.id))];
}

/** Deterministic HMAC-SHA256 key possession proof embedded in `room_join` entries. */
export function computeRoomJoinProof(roomKey: Uint8Array, roomId: string, pubkey: string): string {
  return bytesToHex(hmac(sha256, roomKey, new TextEncoder().encode(roomJoinProofMessage(roomId, pubkey))));
}

export interface PrivateRoomStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PrivateRoomDeps {
  storage: PrivateRoomStorageLike;
  flushStorage: () => void;
  logEntries: (name: string) => LogEntry[];
  logAppend: (name: string, body: object, opts?: { flush?: boolean }) => Promise<void>;
  refreshLog: (name: string, force?: boolean, urgent?: boolean) => Promise<void>;
  logOfRoom: (roomId: string) => string;
  nodeGet: (key: string) => Promise<string | null>;
  nodePut: (key: string, value: string) => Promise<void>;
  readKeysReady: () => Promise<void>;
  encPubOf: (pubkey: string) => Promise<string>;
  isConnected: () => boolean;
  me: () => string;
  visibleChat: (roomId: string) => ChatMessage[];
  computeLogJoins: (roomId: string, entries: LogEntry[]) => ChatMessage[];
  plain: (key: string, decrypt: () => Promise<string>) => Promise<string>;
  broadcast: (data: unknown) => void;
  addNotification: (to: string, notif: Omit<NotificationItem, "id" | "timestamp" | "read">) => void;
  notifyListeners: () => void;
  now?: () => number;
}

export class PrivateRoomManager {
  private readonly deps: PrivateRoomDeps;
  private readonly now: () => number;


  private privateRoomKeyCache = new Map<string, Uint8Array>();
  /** Past room keys per `<me>|<roomId>`, valid while `logEntries` returns the same array (the raw log is unchanged). */
  private pastKeyCache = new Map<string, { entries: LogEntry[]; keys: Promise<Uint8Array[]> }>();
  private rememberedRooms = new Set<string>();
  private roomsReady: Promise<void> = Promise.resolve();
  private syncingAccess = false;
  private roomsSaveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: PrivateRoomDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
  }

  public startRestore(): void {
    this.roomsReady = this.restoreRoomsFromNode();
  }

  public dispose(): void {
    clearTimeout(this.roomsSaveTimer);
    this.roomsSaveTimer = undefined;
  }

  public readRooms(): PrivateRoom[] {
    try {
      const raw = this.deps.storage.getItem(ROOMS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PrivateRoom[]) : [];
    } catch {
      return [];
    }
  }

  private writeRooms(list: PrivateRoom[]): void {
    this.deps.storage.setItem(ROOMS_STORAGE_KEY, JSON.stringify(list));
  }

  /** Whether I own this room; for an archived River room, also when its River owner key derives from my identity. */
  public isRiverOwner(identity: UserIdentity, room: PrivateRoom): boolean {
    if (room.creator === identity.pubkey) return true;
    return !!room.river?.owner && riverOwnerVk(identity.secretKey, room.id) === room.river.owner;
  }

  private movedToRiver(room: PrivateRoom): boolean {
    return this.deps.logEntries(`room/${room.id}`).some((e) => {
      try {
        return e.author === room.creator && JSON.parse(e.body).type === "room_moved";
      } catch {
        return false;
      }
    });
  }

  /** Fold-level merge used when applying `room/<id>` logs: native rooms take `foldRoom` as authoritative. */
  public mergeFoldedRoom(id: string, room: PrivateRoom): void {
    const list = this.readRooms();
    const existing = list.find((r) => r.id === id);
    const me = this.deps.me();
    const isRiverRoom = !!(room.river || existing?.river);
    const myMembership =
      isRiverRoom &&
      me &&
      (existing?.members?.includes(me) || !!this.deps.storage.getItem(`river_key_${id}`) || this.rememberedRooms.has(id));
    const mergedMembers = isRiverRoom
      ? Array.from(new Set([...(room.members || []), ...(existing?.members || []), ...(myMembership ? [me] : [])]))
      : room.members;
    const mergedKeys = isRiverRoom
      ? { ...(room.encrypted_keys || {}), ...(existing?.encrypted_keys || {}) }
      : room.encrypted_keys;
    const mergedRoom: PrivateRoom = {
      ...existing,
      ...room,
      avatar_url: room.avatar_url !== undefined ? room.avatar_url || undefined : existing?.avatar_url,
      pinned_message_id: room.pinned_message_id, // foldRoom is authoritative (room_pin only)
      gardener_enc_pub: room.gardener_enc_pub,
      bridges: room.bridges, // foldRoom is authoritative: a bridge it dropped must not survive from `existing`
      description: room.description, // foldRoom is authoritative (room_info / room_kick)
      members: mergedMembers,
      encrypted_keys: mergedKeys,
      is_channel: existing?.is_channel ?? room.is_channel,
      linked_room_id: existing?.linked_room_id ?? room.linked_room_id,
      river: existing?.river ?? room.river,
    };
    this.writeRooms([...list.filter((r) => r.id !== id), mergedRoom]);
    this.saveRoomsToNode();
  }

  public mergeRemotePrivateRooms(incoming: PrivateRoom[]): void {
    const list = this.readRooms();
    let changed = false;
    for (const room of incoming) {
      if (!room || !room.id) continue;
      const idx = list.findIndex((r) => r.id === room.id);
      if (idx >= 0) {
        const existing = list[idx];
        const mergedMembers = Array.from(new Set([...(existing.members || []), ...(room.members || [])]));
        const mergedKeys = { ...(existing.encrypted_keys || {}), ...(room.encrypted_keys || {}) };
        list[idx] = {
          ...existing,
          ...room,
          avatar_url: room.avatar_url !== undefined ? room.avatar_url || undefined : existing.avatar_url,
          pinned_message_id: existing.pinned_message_id, // broadcasts/invites carry stale pins; only room_pin sets it
          members: mergedMembers,
          encrypted_keys: mergedKeys,
          bridges: existing.bridges, // only foldRoom (mergeFoldedRoom) or our own add/kick set bridges
          description: existing.description, // same: broadcasts are not trusted for the description
        };
        changed = true;
      } else {
        const { bridges: _untrusted, description: _untrustedDesc, pinned_message_id: _untrustedPin, ...rest } = room;
        list.push(rest);
        changed = true;
      }
    }
    if (changed) {
      this.writeRooms(list);
      this.saveRoomsToNode();
    }
  }

  private replacePrivateRoom(room: PrivateRoom): void {
    const list = this.readRooms();
    this.writeRooms([...list.filter((r) => r.id !== room.id), room]);
    this.saveRoomsToNode();
  }

  private async rememberRoom(roomId: string): Promise<void> {
    if (this.rememberedRooms.has(roomId)) return;
    this.rememberedRooms.add(roomId);
    const me = this.deps.me();
    const known = this.deps.logEntries(`inbox/${me}`).some((e) => {
      try {
        const b = JSON.parse(e.body);
        return e.author === me && b.type === "room_ref" && b.roomId === roomId;
      } catch {
        return false;
      }
    });
    if (!known) {
      await this.deps.logAppend(`inbox/${me}`, { type: "room_ref", roomId }).catch((e) => console.warn("[Freenet] room_ref:", e));
    }
  }

  public async createPrivateRoom(
    identity: UserIdentity,
    name: string,
    memberPubkeys: string[],
    roomId = `privroom_${this.now()}_${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`,
    opts?: { is_channel?: boolean; linked_room_id?: string; avatar_url?: string },
  ): Promise<PrivateRoom> {
    const myEncPub = identity.encPub || (await this.deps.encPubOf(identity.pubkey));
    const created = await createNativeRoomDescriptor(identity, name, roomId, myEncPub, opts);
    this.privateRoomKeyCache.set(roomId, created.roomKey);
    const room = created.room;
    this.mergeRemotePrivateRooms([room]);
    this.deps.broadcast({ type: "private_room", room });
    await this.deps.logAppend(`room/${roomId}`, { type: "private_room", room });
    await this.rememberRoom(roomId);
    for (const member of new Set(memberPubkeys.filter((m) => m && m !== identity.pubkey))) {
      await this.inviteMemberToPrivateRoom(identity, roomId, member).catch((e) =>
        console.warn("[PrivateRoom] Could not invite", member, e),
      );
    }
    seedReadMark(this.deps.storage, roomId);
    this.deps.notifyListeners();
    return (await this.getPrivateRooms(identity)).find((r) => r.id === roomId) ?? room;
  }

  public async setRoomLinkedDiscussion(
    identity: UserIdentity,
    roomId: string,
    linkedRoomId?: string,
  ): Promise<PrivateRoom | null> {
    const room = this.readRooms().find((r) => r.id === roomId);
    if (!room || room.creator !== identity.pubkey) return null;
    room.linked_room_id = linkedRoomId || undefined;
    this.mergeRemotePrivateRooms([room]);
    this.deps.broadcast({ type: "private_room", room });
    await this.deps.logAppend(`room/${roomId}`, { type: "private_room", room });
    this.deps.notifyListeners();
    return room;
  }

  public async setRoomAvatar(identity: UserIdentity, roomId: string, avatarUrl?: string): Promise<PrivateRoom | null> {
    const room = this.readRooms().find((r) => r.id === roomId);
    if (!room) return null;
    const isOwnerOrMod = room.creator === identity.pubkey || (room.moderators ?? []).includes(identity.pubkey);
    if (!isOwnerOrMod) {
      throw new Error("Only the room creator or administrators can change the group picture");
    }
    room.avatar_url = avatarUrl && avatarUrl.trim() ? avatarUrl.trim() : undefined;
    this.mergeRemotePrivateRooms([room]);
    this.deps.broadcast({ type: "private_room", room });
    await this.deps
      .logAppend(`room/${roomId}`, {
        type: "room_avatar",
        roomId,
        avatar_url: room.avatar_url || "",
      })
      .catch((e) => console.warn("[Freenet] room_avatar log:", e));
    this.deps.notifyListeners();
    return room;
  }

  /** Seal and log a `room_info` description (creator/moderators, <= 500 chars, "" clears). */
  public async setRoomDescription(identity: UserIdentity, roomId: string, text: string): Promise<PrivateRoom | null> {
    const room = this.readRooms().find((r) => r.id === roomId);
    if (!room) return null;
    if (!(room.creator === identity.pubkey || (room.moderators ?? []).includes(identity.pubkey))) {
      throw new Error("Only the room creator or administrators can change the group description");
    }
    const clean = (text ?? "").trim();
    if (clean.length > ROOM_DESCRIPTION_MAX) throw new Error(`Description too long (max ${ROOM_DESCRIPTION_MAX} characters)`);
    let enc = "";
    if (clean) {
      const key = await this.getPrivateRoomKey(identity, room);
      if (!key) throw new Error("Room key unavailable");
      enc = await encryptWithSymmetricKey(key, clean);
    }
    const id = `rinfo_${this.now()}_${Math.random().toString(36).substring(2, 8)}`;
    room.description = enc ? { enc, by: identity.pubkey, id } : undefined;
    this.replacePrivateRoom(room);
    await this.deps.logAppend(`room/${roomId}`, { type: "room_info", roomId, id, description_encrypted: enc });
    this.deps.notifyListeners();
    return room;
  }

  /** Decrypted group description, or null (none, unreadable, or over the 500-char cap). */
  public async getRoomDescription(
    identity: UserIdentity,
    room: PrivateRoom,
  ): Promise<{ text: string; by: string; id: string } | null> {
    const d = room.description;
    if (!d?.enc) return null;
    try {
      const key = await this.getPrivateRoomKey(identity, room);
      if (!key) return null;
      const text = await decryptWithSymmetricKey(key, d.enc);
      if (!text || text.startsWith("[Encrypted") || text.length > ROOM_DESCRIPTION_MAX) return null;
      return { text, by: d.by, id: d.id };
    } catch {
      return null;
    }
  }

  public async setRoomPinnedMessage(
    identity: UserIdentity,
    roomId: string,
    messageId?: string | null,
  ): Promise<void> {
    const cleanId = messageId && messageId.trim() ? messageId.trim() : undefined;
    if (roomId.startsWith("privroom_")) {
      const room = this.readRooms().find((r) => r.id === roomId);
      if (room) {
        const isOwnerOrMod = room.creator === identity.pubkey || (room.moderators ?? []).includes(identity.pubkey);
        if (!isOwnerOrMod) {
          throw new Error("Only the room creator or administrators can pin messages");
        }
        this.writeRooms(this.readRooms().map((r) => (r.id === roomId ? { ...r, pinned_message_id: cleanId } : r)));
        this.saveRoomsToNode();
        await this.deps
          .logAppend(`room/${roomId}`, {
            type: "room_pin",
            roomId,
            messageId: cleanId || "",
          })
          .catch((e) => console.warn("[Freenet] room_pin log:", e));
      }
    } else {
      this.deps.storage.setItem(`freenet_pin_${roomId}`, cleanId || "");
      await this.deps
        .logAppend(this.deps.logOfRoom(roomId), {
          type: "room_pin",
          roomId,
          messageId: cleanId || "",
        })
        .catch((e) => console.warn("[Freenet] room_pin log:", e));
    }
    this.deps.notifyListeners();
  }

  public getRoomPinnedMessageId(roomId: string): string | null {
    if (roomId.startsWith("privroom_")) {
      const room = this.readRooms().find((r) => r.id === roomId);
      return room?.pinned_message_id || null;
    }
    return this.deps.storage.getItem(`freenet_pin_${roomId}`) || null;
  }

  public async getPrivateRooms(identity: UserIdentity): Promise<PrivateRoom[]> {
    await this.roomsReady;
    void this.deps.refreshLog(`inbox/${identity.pubkey}`);
    const list = this.readRooms();
    let listModified = false;
    for (const r of list) {
      if (
        r?.river &&
        !r.members?.includes(identity.pubkey) &&
        (this.deps.storage.getItem(`river_key_${r.id}`) || this.rememberedRooms.has(r.id))
      ) {
        r.members = [...new Set([...(r.members || []), identity.pubkey])];
        listModified = true;
      }
      if (!r?.river && r.members?.includes(identity.pubkey)) {
        void this.deps.refreshLog(`room/${r.id}`);
        if (this.deps.isConnected()) void this.rememberRoom(r.id);
      }
    }
    if (listModified) {
      this.writeRooms(list);
      this.saveRoomsToNode();
    }
    if (this.deps.isConnected() && !this.syncingAccess) {
      this.syncingAccess = true;
      void this.syncRoomAccess(identity, list).finally(() => (this.syncingAccess = false));
    }
    return list
      .filter((r) => !(!r.river && this.movedToRiver(r)))
      .filter(
        (r) =>
          r &&
          ((r.members && r.members.includes(identity.pubkey)) ||
            (r.river && (!!this.deps.storage.getItem(`river_key_${r.id}`) || this.rememberedRooms.has(r.id)))) &&
          !this.deps.storage.getItem(`freenet_room_left_${identity.pubkey}_${r.id}`) &&
          !hasLeftRoom(this.deps.logEntries(`room/${r.id}`), r.id, identity.pubkey),
      );
  }

  private async syncRoomAccess(identity: UserIdentity, list: PrivateRoom[]): Promise<void> {
    const inbox = `inbox/${identity.pubkey}`;
    for (const r of list) {
      if (this.deps.storage.getItem(`freenet_room_left_${identity.pubkey}_${r.id}`)) {
        const mark = `room_hide_sent_${r.id}`;
        if (this.deps.storage.getItem(mark)) continue;
        this.deps.storage.setItem(mark, "1");
        await this.deps
          .logAppend(inbox, { type: "room_hide", roomId: r.id })
          .catch(() => this.deps.storage.removeItem(mark));
        continue;
      }
    }
  }

  public async getPrivateRoomKey(identity: UserIdentity, room: PrivateRoom): Promise<Uint8Array | null> {
    if (room.river) return null;
    const myEncryptedKey = room.encrypted_keys?.[identity.pubkey] ?? room.encrypted_keys?.[identity.pubkey.toLowerCase()];
    if (!myEncryptedKey) return null;
    const cacheKey = `${room.id}:${myEncryptedKey}:${room.keys_enc_pub ?? ""}`;
    const cached = this.privateRoomKeyCache.get(cacheKey) ?? this.privateRoomKeyCache.get(room.id);
    if (cached && this.privateRoomKeyCache.has(cacheKey)) return cached;
    await this.deps.readKeysReady();

    const key = await this.openCopy(identity, room, myEncryptedKey);
    if (key) {
      this.privateRoomKeyCache.set(cacheKey, key);
      return key;
    }
    return null;
  }

  /** Open a sealed room-key copy with each sealer the room entry may have used. */
  private async openCopy(
    identity: UserIdentity,
    room: Pick<PrivateRoom, "keys_enc_pub" | "gardener_enc_pub" | "creator_enc_pub" | "creator">,
    copy: string,
  ): Promise<Uint8Array | null> {
    return (
      (room.keys_enc_pub ? await decryptRoomKeyFromPeer(identity.secretKey, room.keys_enc_pub, copy) : null) ??
      (room.gardener_enc_pub ? await decryptRoomKeyFromPeer(identity.secretKey, room.gardener_enc_pub, copy) : null) ??
      (await decryptRoomKeyFromPeer(identity.secretKey, room.creator_enc_pub || room.creator, copy)) ??
      (await decryptRoomKeyFromPeer(identity.secretKey, identity.encPub, copy))
    );
  }

  /**
   * Every room key ever sealed to me in `room/<id>` (before kicks/bridge/Gardener rotations), from entries the fold
   * accepted only. A key never sealed to me (e.g. after my kick) is never found.
   */
  public pastRoomKeys(identity: UserIdentity, room: PrivateRoom): Promise<Uint8Array[]> {
    if (room.river) return Promise.resolve([]);
    const entries = this.deps.logEntries(`room/${room.id}`);
    const ck = `${identity.pubkey}|${room.id}`;
    const hit = this.pastKeyCache.get(ck);
    if (hit && hit.entries === entries) return hit.keys;
    const me = identity.pubkey.toLowerCase();
    const seen = new Set<string>();
    const copies: { copy: string; sealers: Pick<PrivateRoom, "keys_enc_pub" | "gardener_enc_pub" | "creator_enc_pub" | "creator"> }[] = [];
    foldRoom(entries, room.id, (r) => {
      const copy = r.encrypted_keys?.[me];
      if (!copy) return;
      const sig = `${copy}|${r.keys_enc_pub ?? ""}|${r.gardener_enc_pub ?? ""}|${r.creator_enc_pub || r.creator}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      copies.push({ copy, sealers: { keys_enc_pub: r.keys_enc_pub, gardener_enc_pub: r.gardener_enc_pub, creator_enc_pub: r.creator_enc_pub, creator: r.creator } });
    });
    const keys = (async () => {
      await this.deps.readKeysReady();
      const byHex = new Map<string, Uint8Array>();
      for (const { copy, sealers } of copies) {
        const k = await this.openCopy(identity, sealers, copy).catch(() => null);
        if (k) byHex.set(bytesToHex(k), k);
      }
      return [...byHex.values()];
    })();
    this.pastKeyCache.set(ck, { entries, keys });
    return keys;
  }

  /** Decrypt a `sym:` room text with the current key, then each past key sealed to me; the placeholder if none opens it. */
  public async decryptRoomText(identity: UserIdentity, room: PrivateRoom, text: string): Promise<string> {
    const current = await this.getPrivateRoomKey(identity, room);
    const out = current ? await decryptWithSymmetricKey(current, text) : "[Encrypted room message - unable to decrypt]";
    if (!out.startsWith("[Encrypted room message")) return out;
    const curHex = current ? bytesToHex(current) : "";
    for (const k of await this.pastRoomKeys(identity, room)) {
      if (bytesToHex(k) === curHex) continue;
      const p = await decryptWithSymmetricKey(k, text);
      if (!p.startsWith("[Encrypted room message")) return p;
    }
    return out;
  }

  public async getPrivateRoomDecryptedName(identity: UserIdentity, room: PrivateRoom): Promise<string> {
    // River rooms kept no name of their own on this device: only River knew it
    if (room.river) return `River archive (${room.id.slice(-6)})`;
    try {
      const key = await this.getPrivateRoomKey(identity, room);
      if (key && room.name_encrypted) {
        const decrypted = await decryptWithSymmetricKey(key, room.name_encrypted);
        if (!decrypted.startsWith("[Encrypted")) {
          return decrypted;
        }
      }
    } catch (e) {
      console.warn("Failed to decrypt private room name:", e);
    }
    return `Private Room (${room.id.slice(9, 15)})`;
  }

  public async inviteMemberToPrivateRoom(
    identity: UserIdentity,
    roomId: string,
    newMemberPubkey: string,
  ): Promise<PrivateRoom> {
    await this.deps.refreshLog(`room/${roomId}`, true);
    const rooms = await this.getPrivateRooms(identity);
    const room = rooms.find((r) => r.id === roomId);
    if (!room) throw new Error("Private room not found or unauthorized");
    if (room.river) throw new Error(RIVER_RETIRED);
    if (room.creator !== identity.pubkey) {
      throw new Error("Only the room creator can invite (others can share the invite link)");
    }

    const roomKey = await this.getPrivateRoomKey(identity, room);
    if (!roomKey) throw new Error("Cannot decrypt room key to invite peer");

    const encKey = await encryptRoomKeyForPeer(identity.secretKey, await this.deps.encPubOf(newMemberPubkey), roomKey);
    room.encrypted_keys[newMemberPubkey] = encKey;
    if (!room.members.includes(newMemberPubkey)) room.members.push(newMemberPubkey);

    this.mergeRemotePrivateRooms([room]);
    this.deps.broadcast({ type: "private_room", room });
    await this.deps.logAppend(`room/${room.id}`, { type: "private_room", room });
    await this.deps.logAppend(`inbox/${newMemberPubkey}`, { type: "room_invite", room });
    this.deps.addNotification(newMemberPubkey, {
      type: "chat",
      from: identity.pubkey,
      text: "invited you to an encrypted Private Room",
      linkRoomId: room.id,
    });
    this.deps.notifyListeners();
    return room;
  }

  public saveRoomsToNode(): void {
    if (!this.deps.me()) return;
    clearTimeout(this.roomsSaveTimer);
    this.roomsSaveTimer = setTimeout(() => void this.putRoomsToNode(), 500);
  }

  private async putRoomsToNode(): Promise<void> {
    const me = this.deps.me();
    let saved: PrivateRoom[] = [];
    try {
      saved = JSON.parse((await this.deps.nodeGet(`privrooms:${me}`)) || "[]");
    } catch {}
    const local = this.readRooms();
    await this.deps.nodePut(`privrooms:${me}`, JSON.stringify(mergeRoomBackup(local, saved, me)));
  }

  private async restoreRoomsFromNode(): Promise<void> {
    const me = this.deps.me();
    const raw = await this.deps.nodeGet(`privrooms:${me}`);
    if (!raw) return;
    let saved: PrivateRoom[];
    try {
      saved = JSON.parse(raw);
    } catch {
      return;
    }
    const localList = this.readRooms();
    const haveMap = new Map(localList.map((r) => [r.id, r]));
    const missing = saved.filter(
      (r) =>
        r?.id &&
        Array.isArray(r.members) &&
        r.members.includes(me) &&
        (!haveMap.has(r.id) || !haveMap.get(r.id)!.members?.includes(me)),
    );
    if (!missing.length) return;
    this.mergeRemotePrivateRooms(missing);
    for (const r of missing) if (!r.river) void this.deps.refreshLog(`room/${r.id}`);
    this.deps.notifyListeners();
  }

  public async addGardenerToPrivateRoom(identity: UserIdentity, roomId: string): Promise<PrivateRoom> {
    const gardener = AI_REPORTERS[0]?.toLowerCase();
    if (!gardener) throw new Error("The Gardener key is not configured");
    if (identity.pubkey.toLowerCase() !== RADICA_MAINTAINER.toLowerCase()) {
      throw new Error("Only Radica's maintainer can enable The Gardener");
    }
    await this.deps.refreshLog(`room/${roomId}`, true);
    const rooms = await this.getPrivateRooms(identity);
    const room = rooms.find((r) => r.id === roomId);
    if (!room) throw new Error("Private room not found or unauthorized");
    if (room.river || room.is_channel) throw new Error("The Gardener only supports native E2EE groups");

    const meLow = identity.pubkey.toLowerCase();
    const byCreator = room.creator.toLowerCase() === meLow;
    const isMod = (room.moderators ?? []).some((m) => m.toLowerCase() === meLow);
    if (!byCreator && !isMod) {
      throw new Error("Only the room creator or a room moderator can add The Gardener");
    }

    const roomKey = await this.getPrivateRoomKey(identity, room);
    if (!roomKey) throw new Error("Cannot decrypt room key to add The Gardener");

    const encKey = await encryptRoomKeyForPeer(identity.secretKey, await this.deps.encPubOf(gardener), roomKey);
    room.encrypted_keys = { ...(room.encrypted_keys ?? {}), [gardener]: encKey };
    if (!room.members.some((m) => m.toLowerCase() === gardener)) room.members = [...room.members, gardener];
    const mods = room.moderators ?? [];
    if (!mods.some((m) => m.toLowerCase() === gardener)) room.moderators = [...mods, gardener];
    room.gardener_enc_pub = identity.encPub;

    this.replacePrivateRoom(room);
    this.deps.broadcast({ type: "private_room", room });
    if (byCreator) await this.deps.logAppend(`room/${room.id}`, { type: "private_room", room }, { flush: true });
    await this.deps.logAppend(
      `room/${room.id}`,
      { type: "room_gardener", roomId: room.id, on: true, target: gardener, encrypted_key: encKey, inviter_enc_pub: identity.encPub },
      { flush: true },
    );
    await this.deps.logAppend(`inbox/${gardener}`, { type: "room_invite", room }, { flush: true });
    this.deps.notifyListeners();
    return room;
  }

  /** Adds a bridge (a relay member, not a moderator) to a native group: seals the room key for it and appends `room_bridge`. */
  public async addBridgeToPrivateRoom(identity: UserIdentity, roomId: string, bridgePk: string): Promise<PrivateRoom> {
    const bridge = bridgePk.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(bridge)) throw new Error("Invalid bridge key (expected 64 hex characters)");
    if (AI_REPORTERS.some((g) => g.toLowerCase() === bridge)) throw new Error("The Gardener cannot be added as a bridge");
    await this.deps.refreshLog(`room/${roomId}`, true);
    const rooms = await this.getPrivateRooms(identity);
    const room = rooms.find((r) => r.id === roomId);
    if (!room) throw new Error("Private room not found or unauthorized");
    if (room.river || room.is_channel) throw new Error("Bridges only support native groups");
    if (room.creator.toLowerCase() === bridge) throw new Error("The room creator cannot be a bridge");

    const meLow = identity.pubkey.toLowerCase();
    const byCreator = room.creator.toLowerCase() === meLow;
    const isMod = (room.moderators ?? []).some((m) => m.toLowerCase() === meLow);
    if (!byCreator && !isMod) throw new Error("Only the room creator or a room moderator can add a bridge");
    if (room.members.some((m) => m.toLowerCase() === bridge) && !Object.keys(room.bridges ?? {}).some((k) => k.toLowerCase() === bridge)) {
      throw new Error("This key is already a room member: a bridge needs its own dedicated key");
    }

    const roomKey = await this.getPrivateRoomKey(identity, room);
    if (!roomKey) throw new Error("Cannot decrypt room key to add the bridge");

    const encKey = await encryptRoomKeyForPeer(identity.secretKey, await this.deps.encPubOf(bridge), roomKey);
    room.encrypted_keys = { ...(room.encrypted_keys ?? {}), [bridge]: encKey };
    if (!room.members.some((m) => m.toLowerCase() === bridge)) room.members = [...room.members, bridge];
    room.bridges = { ...(room.bridges ?? {}), [bridge]: identity.encPub };

    this.replacePrivateRoom(room);
    this.deps.broadcast({ type: "private_room", room });
    if (byCreator) await this.deps.logAppend(`room/${room.id}`, { type: "private_room", room }, { flush: true });
    await this.deps.logAppend(
      `room/${room.id}`,
      { type: "room_bridge", roomId: room.id, on: true, target: bridge, encrypted_key: encKey, inviter_enc_pub: identity.encPub },
      { flush: true },
    );
    await this.deps.logAppend(`inbox/${bridge}`, { type: "room_invite", room }, { flush: true });
    this.deps.notifyListeners();
    return room;
  }

  public async kickMemberFromPrivateRoom(
    identity: UserIdentity,
    roomId: string,
    targetPubkey: string,
  ): Promise<PrivateRoom> {
    await this.deps.refreshLog(`room/${roomId}`, true);
    const rooms = await this.getPrivateRooms(identity);
    const room = rooms.find((r) => r.id === roomId);
    if (!room) throw new Error("Private room not found or unauthorized");
    if (room.river) throw new Error(RIVER_RETIRED);

    const byCreator = room.creator === identity.pubkey;
    const mods = room.moderators ?? [];
    const targetIsGardener = AI_REPORTERS.some((g) => g.toLowerCase() === targetPubkey.toLowerCase());
    if (!byCreator && !mods.includes(identity.pubkey)) throw new Error("Only the room creator or a moderator can kick members");
    if (targetPubkey === room.creator) throw new Error("The room creator cannot be kicked");
    if (!byCreator && mods.includes(targetPubkey) && !targetIsGardener) {
      throw new Error("Only the room creator can kick a moderator");
    }

    const targetLower = targetPubkey.toLowerCase();
    const oldRoomKey = await this.getPrivateRoomKey(identity, room);
    const roomEntries = this.deps.logEntries(`room/${room.id}`);
    const { creatorListed, joinProofs } = roomJoinProofs(roomEntries, room.id);
    const legacyProvenJoiners = new Set<string>();
    if (oldRoomKey) {
      for (const le of roomEntries) {
        const sender = le.author.toLowerCase();
        if (creatorListed.has(sender) || legacyProvenJoiners.has(sender)) continue;
        try {
          const parsed = JSON.parse(le.body);
          if (parsed?.type === "chat" && typeof parsed?.message?.text === "string" && parsed.message.text.startsWith("sym:")) {
            const plain = await this.decryptRoomText(identity, room, parsed.message.text);
            if (!plain.startsWith("[Encrypted room message")) legacyProvenJoiners.add(sender);
          }
        } catch {}
      }
    }

    room.members = room.members.filter((m) => {
      const ml = m.toLowerCase();
      if (ml === targetLower) return false;
      if (ml === room.creator.toLowerCase() || ml === identity.pubkey.toLowerCase() || creatorListed.has(ml)) return true;
      if (!oldRoomKey) return false;
      return joinProofs.get(ml) === computeRoomJoinProof(oldRoomKey, room.id, ml) || legacyProvenJoiners.has(ml);
    });
    room.moderators = mods.filter((m) => m.toLowerCase() !== targetLower && room.members.includes(m));
    delete room.encrypted_keys?.[targetPubkey];
    delete room.encrypted_keys?.[targetLower];

    const newRoomKey = generateRoomKey();
    const currentName = await this.getPrivateRoomDecryptedName(identity, room);
    room.name_encrypted = await encryptWithSymmetricKey(newRoomKey, currentName);
    // Re-seal the description with the new key (like the name), else it is dropped.
    const currentDesc = await this.getRoomDescription(identity, room);
    room.description = currentDesc
      ? { enc: await encryptWithSymmetricKey(newRoomKey, currentDesc.text), by: identity.pubkey, id: currentDesc.id }
      : undefined;
    for (const ck of [...this.privateRoomKeyCache.keys()]) {
      if (ck === room.id || ck.startsWith(`${room.id}:`)) this.privateRoomKeyCache.delete(ck);
    }
    const updatedKeys: Record<string, string> = {};
    for (const m of room.members) {
      try {
        updatedKeys[m] = await encryptRoomKeyForPeer(identity.secretKey, await this.deps.encPubOf(m), newRoomKey);
      } catch (e) {
        console.warn(`Could not re-encrypt key for member ${m}:`, e);
      }
    }
    room.encrypted_keys = updatedKeys;
    room.keys_enc_pub = byCreator ? undefined : identity.encPub;
    room.gardener_enc_pub = undefined;
    // Same as foldRoom's room_kick: the kicked bridge goes, the others' copies are now sealed by the rotating key.
    if (room.bridges) {
      const sealer = room.keys_enc_pub ?? room.creator_enc_pub ?? room.creator;
      const kept = Object.keys(room.bridges).filter((k) => k !== targetLower && room.members.includes(k));
      room.bridges = kept.length ? Object.fromEntries(kept.map((k) => [k, sealer])) : undefined;
    }
    const newSelfEnc = updatedKeys[identity.pubkey];
    if (newSelfEnc) this.privateRoomKeyCache.set(`${room.id}:${newSelfEnc}:${room.keys_enc_pub ?? ""}`, newRoomKey);

    this.replacePrivateRoom(room);
    this.deps.broadcast({ type: "private_room_kick", roomId, kicked: targetPubkey, room });
    if (byCreator) await this.deps.logAppend(`room/${room.id}`, { type: "private_room", room }, { flush: true });
    await this.deps.logAppend(
      `room/${room.id}`,
      {
        type: "room_kick",
        roomId: room.id,
        target: targetPubkey,
        name_encrypted: room.name_encrypted,
        ...(room.description ? { description_encrypted: room.description.enc, description_id: room.description.id } : {}),
        encrypted_keys: room.encrypted_keys,
        keys_enc_pub: room.keys_enc_pub,
      },
      { flush: true },
    );
    this.deps.notifyListeners();
    return room;
  }

  public async leavePrivateRoom(identity: UserIdentity, roomId: string): Promise<void> {
    const room = (await this.getPrivateRooms(identity)).find((r) => r.id === roomId);
    if (!room) throw new Error("Private room not found or unauthorized");
    if (room.creator !== identity.pubkey) await this.deps.logAppend(`room/${roomId}`, { type: "room_leave", roomId });
    this.deps.storage.setItem(`freenet_room_left_${identity.pubkey}_${roomId}`, String(this.now()));
    await this.deps.logAppend(`inbox/${identity.pubkey}`, { type: "room_hide", roomId });
    this.privateRoomKeyCache.delete(roomId);
    this.pastKeyCache.delete(`${identity.pubkey}|${roomId}`);
    const keys = { ...room.encrypted_keys };
    delete keys[identity.pubkey];
    delete keys[identity.pubkey.toLowerCase()];
    this.replacePrivateRoom({
      ...room,
      members: room.members.filter((m) => m !== identity.pubkey),
      moderators: (room.moderators ?? []).filter((m) => m !== identity.pubkey),
      encrypted_keys: keys,
    });
    this.deps.notifyListeners();
  }

  public async setPrivateRoomModerator(
    identity: UserIdentity,
    roomId: string,
    target: string,
    on: boolean,
  ): Promise<PrivateRoom> {
    await this.deps.refreshLog(`room/${roomId}`, true);
    const room = (await this.getPrivateRooms(identity)).find((r) => r.id === roomId);
    if (!room) throw new Error("Private room not found or unauthorized");
    if (room.river) throw new Error(RIVER_RETIRED);
    if (room.creator !== identity.pubkey) throw new Error("Only the room creator can name moderators");
    if (target === room.creator || !room.members.includes(target)) {
      throw new Error("Only a member other than the creator can be a moderator");
    }
    const current = room.moderators ?? [];
    room.moderators = on ? [...new Set([...current, target])] : current.filter((m) => m !== target);
    this.replacePrivateRoom(room);
    this.deps.broadcast({ type: "private_room", room });
    await this.deps.logAppend(`room/${room.id}`, { type: "private_room", room });
    this.deps.notifyListeners();
    return room;
  }

  /** This device's last readable copy of a River room's messages. */
  public riverArchive(roomId: string): ChatMessage[] {
    const cleared = Number(this.deps.storage.getItem(`freenet_chat_cleared_${roomId}`) || 0);
    try {
      return (JSON.parse(this.deps.storage.getItem(`radica_river_archive_${roomId}`) || "[]") as ChatMessage[]).filter((m) => m.timestamp > cleared);
    } catch {
      return [];
    }
  }

  /** The native room a River room moved to: this device's mark, or its owner's `room_migrated` entry. */
  public riverMigratedTo(room: PrivateRoom): string | null {
    const local = this.deps.storage.getItem(`river_migrated_${room.id}`);
    if (local) return local;
    for (const e of this.deps.logEntries(`room/${room.id}`)) {
      try {
        const b = JSON.parse(e.body);
        if (e.author === room.creator && b.type === "room_migrated" && typeof b.to === "string") return b.to;
      } catch {}
    }
    return null;
  }

  /** Owner only: move an archived River room to a native room of the same kind, from what this device knows: its
   *  Radica members and moderators, and a channel's subscribers from its room log. River held the name and history,
   *  so the owner names the new room and the history stays in the archive. */
  public async migrateRiverRoom(identity: UserIdentity, roomId: string, name: string): Promise<PrivateRoom> {
    const room = this.readRooms().find((r) => r.id === roomId);
    if (!room?.river) throw new Error("Not a River room");
    if (!this.isRiverOwner(identity, room)) throw new Error("Only the room owner can migrate it");
    const moved = this.riverMigratedTo(room);
    const done = moved && this.readRooms().find((r) => r.id === moved);
    if (done) return done;
    if (!name.trim()) throw new Error("Give the new room a name");
    await this.deps.refreshLog(`room/${room.id}`, true).catch(() => {});
    const moderators = room.moderators ?? [];
    const joiners = room.is_channel ? roomJoiners(this.deps.logEntries(`room/${room.id}`), room.id, new Set([room.creator, ...moderators])) : [];
    const invitees = [...new Set([...room.members, ...joiners])].filter((m) => m && m !== identity.pubkey);
    const native = await this.createPrivateRoom(identity, name.trim(), invitees, undefined, {
      ...(room.is_channel ? { is_channel: true } : {}),
      ...(room.avatar_url ? { avatar_url: room.avatar_url } : {}),
    });
    for (const m of moderators) {
      if (!native.members.includes(m)) continue;
      await this.setPrivateRoomModerator(identity, native.id, m, true).catch((e) => console.warn("[PrivateRoom] migrate moderator:", e));
    }
    this.deps.storage.setItem(`river_migrated_${room.id}`, native.id);
    await this.deps.logAppend(`room/${room.id}`, { type: "room_migrated", to: native.id });
    this.deps.notifyListeners();
    return native;
  }

  private unhideRoom(identity: UserIdentity, roomId: string): void {
    const key = `freenet_room_left_${identity.pubkey}_${roomId}`;
    if (
      this.deps.storage.getItem(key) === null &&
      !foldChatHides(this.deps.logEntries(`inbox/${identity.pubkey}`), identity.pubkey).rooms[roomId]
    ) {
      return;
    }
    this.deps.storage.removeItem(key);
    void this.deps
      .logAppend(`inbox/${identity.pubkey}`, { type: "room_hide", roomId, on: false })
      .catch((e) => console.warn("[Freenet] room_hide:", e));
  }

  public getPrivateRoomInviteLink(
    room: PrivateRoom,
    roomKey: Uint8Array,
    roomName: string,
    linkedRoomKey?: Uint8Array | null,
  ): string {
    return buildPrivateRoomInviteLink(room, roomKey, roomName, linkedRoomKey);
  }

  public async joinPrivateRoomFromInvite(
    identity: UserIdentity,
    inviteData: {
      roomId: string;
      name: string;
      keyHex: string;
      creator: string;
      is_channel?: boolean;
      linked_room_id?: string;
      linked_key_hex?: string;
      river?: { owner: string; k: string; member: string; secret?: string };
    },
  ): Promise<PrivateRoom> {
    const { roomId, name, keyHex, creator, is_channel, linked_room_id, linked_key_hex } = inviteData;
    this.unhideRoom(identity, roomId);
    if (inviteData.river) throw new Error("River invite links no longer work: River rooms are retired. Ask for the room's new Radica invite.");
    const roomKey = hexToBytes(keyHex);
    if (roomKey.length !== 32) {
      throw new Error("Invalid room key in invite link");
    }

    const encKeyForSelf = await encryptRoomKeyForPeer(identity.secretKey, identity.encPub, roomKey);
    this.privateRoomKeyCache.set(`${roomId}:${encKeyForSelf}:`, roomKey);

    const existingRooms = await this.getPrivateRooms(identity);
    let room = existingRooms.find((r) => r.id === roomId);
    if (room) {
      if (!room.members.includes(identity.pubkey)) room.members.push(identity.pubkey);
      if (!room.encrypted_keys) room.encrypted_keys = {};
      room.encrypted_keys[identity.pubkey] = encKeyForSelf;
      if (is_channel) room.is_channel = true;
      if (linked_room_id) room.linked_room_id = linked_room_id;
    } else {
      const name_encrypted = await encryptWithSymmetricKey(roomKey, name);
      room = {
        id: roomId,
        creator: creator || identity.pubkey,
        name_encrypted,
        members: creator && creator !== identity.pubkey ? [creator, identity.pubkey] : [identity.pubkey],
        encrypted_keys: { [identity.pubkey]: encKeyForSelf },
        created_at: this.now(),
        sig: "invite_join",
        ...(is_channel ? { is_channel: true } : {}),
        ...(linked_room_id ? { linked_room_id } : {}),
      };
    }

    this.mergeRemotePrivateRooms([room]);
    this.deps.broadcast({ type: "private_room", room });
    const key_proof = computeRoomJoinProof(roomKey, roomId, identity.pubkey);
    await this.deps.logAppend(`room/${roomId}`, { type: "room_join", roomId, encrypted_key: encKeyForSelf, key_proof });
    await this.rememberRoom(roomId);

    if (linked_room_id && linked_key_hex && linked_key_hex.length === 64) {
      await this.joinPrivateRoomFromInvite(identity, {
        roomId: linked_room_id,
        name: `${name} · Comments`,
        keyHex: linked_key_hex,
        creator,
        linked_room_id: roomId,
      }).catch((e) => console.warn("[Freenet] Could not join linked discussion room", linked_room_id, e));
    }

    this.deps.flushStorage();
    this.deps.notifyListeners();
    return room;
  }

  public async sendPrivateRoomChatMessage(
    identity: UserIdentity,
    room: PrivateRoom,
    text: string,
    replyTo?: string,
  ): Promise<ChatMessage> {
    if (room.river) throw new Error(RIVER_RETIRED);
    if (room.is_channel) {
      const isOwner = identity.pubkey === room.creator;
      const isModerator = (room.moderators ?? []).includes(identity.pubkey);
      if (!isOwner && !isModerator) {
        throw new Error("This broadcast channel is read-only. Only the owner or administrators can post messages.");
      }
    }

    const roomKey = await this.getPrivateRoomKey(identity, room);
    if (!roomKey) throw new Error("Unauthorized: no room key found to encrypt message");

    const encryptedText = await encryptWithSymmetricKey(roomKey, text);
    const id = `msg_${this.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const timestamp = this.now();
    const sigMsg = formatChatMessageSignatureMessage(id, room.id, identity.pubkey, "privateroom", text, timestamp);
    const sig = await identity.sign(sigMsg);

    const message: ChatMessage = {
      id,
      room_id: room.id,
      private_room_id: room.id,
      sender: identity.pubkey,
      text: encryptedText,
      timestamp,
      sig,
      ...(replyTo ? { reply_to: replyTo } : {}),
    };

    const storageKey = `freenet_chat_${room.id}`;
    const raw = this.deps.storage.getItem(storageKey);
    const messages: ChatMessage[] = raw ? JSON.parse(raw) : [];
    messages.push(message);
    this.deps.storage.setItem(storageKey, JSON.stringify(messages));

    this.deps.broadcast({ type: "chat", message });
    await this.deps.logAppend(`room/${room.id}`, { type: "chat", message });

    return { ...message, text };
  }

  public async getPrivateRoomChatMessages(identity: UserIdentity, room: PrivateRoom): Promise<ChatMessage[]> {
    if (room.river) return this.riverArchive(room.id);
    void this.deps.refreshLog(`room/${room.id}`);
    const entries = this.deps.logEntries(`room/${room.id}`);
    const joins = this.deps.computeLogJoins(room.id, entries);
    const messages = this.deps.visibleChat(room.id);

    const roomKey = await this.getPrivateRoomKey(identity, room);
    const rawList = !roomKey
      ? messages
      : await Promise.all(
          messages.map(async (msg) => {
            if (msg.text && msg.text.startsWith("sym:")) {
              return {
                ...msg,
                text: await this.deps.plain(`sym|${identity.pubkey}|${room.id}|${msg.text}`, () =>
                  this.decryptRoomText(identity, room, msg.text),
                ),
              };
            }
            return msg;
          }),
        );
    const list = filterChannelMessages(room, rawList);
    return [...list, ...joins].sort((a, b) => a.timestamp - b.timestamp);
  }
}

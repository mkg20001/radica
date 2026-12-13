// A long-lived test persona on the testnet (TASK-100, the Matrix bridge e2e): Radica's own client code as one persona,
// driven over JSON lines. Bundled to `<testnet>/build/persona.mjs` by build.mjs (as seed.mjs); the e2e runs
//   node persona.mjs --persona alice      with RADICA_HOME (its own store), RADICA_WEB_URL (the testnet Radica), RADICA_NO_MESH=1
// Request on stdin `{ id, op, ...args }`, reply on stdout `{ id, ok, result }` / `{ id, ok: false, error }` (one line
// each, in order), logs on stderr and in RADICA_HOME/chat.log. The protocol (ops, required arguments, framing) is
// `ui/scripts/matrix-e2e-lib.mjs`. Ops: whoami, createGroup {name}, addBridge {roomId, key}, send {roomId, text},
// messages {roomId}, room {roomId}, quit. It never saves the persona's feed: a fresh store must not re-push it.
import { createInterface } from "node:readline";
import { encodeDriverReply, parseDriverRequest } from "../scripts/matrix-e2e-lib.mjs";
import { personaById, personaPubkey } from "./personas.ts";

const say = (msg: string) => process.stderr.write(`[persona] ${msg}\n`);

function personaArg(argv: string[]): string {
  const i = argv.indexOf("--persona");
  const id = i >= 0 ? argv[i + 1] : undefined;
  if (!id || argv.length !== 2) throw new Error("usage: persona.mjs --persona <id>");
  return id;
}

let id: string;
try {
  id = personaArg(process.argv.slice(2));
  if (!personaById(id)) throw new Error(`unknown persona ${id}`);
  // the client code opens RADICA_HOME's store (never the default ~/.radica) and reaches the node RADICA_WEB_URL names
  for (const v of ["RADICA_HOME", "RADICA_WEB_URL"]) if (!process.env[v]) throw new Error(`${v} is not set`);
} catch (e) {
  process.stderr.write(`persona: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(2);
}
const persona = personaById(id)!;

// only now load the client code; seedWorker.ts imports the native bridge first, as the client needs
const { connect, flush } = await import("./seedWorker.ts");
const { shutdown } = await import("../cli/node-bridge.ts");
const { freenet } = await import("../src/freenet.ts");
const { getIdentity } = await import("../src/crypto.ts");
const { safeStorage } = await import("../src/storage.ts");
const { bridgedView } = await import("../src/bridge.ts");
type UserIdentity = import("../src/types.ts").UserIdentity;
type PrivateRoom = import("../src/types.ts").PrivateRoom;

safeStorage.setItem("radica_ed25519_seed", persona.seed);
const me = (await getIdentity()) as UserIdentity;
if (!me || me.pubkey !== personaPubkey(persona.seed)) {
  say("could not load the persona's identity");
  process.exit(1);
}
freenet.setIdentity(me);
await connect();
say(`${persona.id} (${me.pubkey.slice(0, 8)}…) connected`);

const flushLogs = (...names: string[]) => flush(new Set(), new Set(names));

async function roomOf(roomId: string): Promise<PrivateRoom> {
  await freenet.refreshLog(`room/${roomId}`, true);
  const room = (await freenet.getPrivateRooms(me)).find((r) => r.id === roomId);
  if (!room) throw new Error(`group ${roomId} not found (or ${persona.id} is not a member)`);
  return room;
}

const roomView = (room: PrivateRoom) => ({
  creator: room.creator,
  members: [...(room.members ?? [])],
  bridges: Object.keys(room.bridges ?? {}),
});

let quitting = false;

async function handle(op: string, args: Record<string, string>): Promise<unknown> {
  switch (op) {
    case "whoami":
      return { pubkey: me.pubkey, name: persona.name };
    case "createGroup": {
      const room = await freenet.createPrivateRoom(me, args.name, []);
      await flushLogs(`room/${room.id}`, `inbox/${me.pubkey}`);
      return { roomId: room.id };
    }
    case "addBridge": {
      const room = await freenet.addBridgeToPrivateRoom(me, args.roomId, args.key);
      await flushLogs(`room/${room.id}`, `inbox/${args.key.trim().toLowerCase()}`);
      return { members: [...room.members], bridges: Object.keys(room.bridges ?? {}) };
    }
    case "send": {
      const msg = await freenet.sendPrivateRoomChatMessage(me, await roomOf(args.roomId), args.text);
      await flushLogs(`room/${args.roomId}`);
      return { id: msg.id };
    }
    case "messages": {
      const room = await roomOf(args.roomId);
      const list = await freenet.getPrivateRoomChatMessages(me, room);
      return list.map((m) => ({
        id: m.id,
        sender: m.sender,
        text: m.text,
        timestamp: m.timestamp,
        join: Array.isArray((m as { join_members?: unknown }).join_members),
        relay: bridgedView(m, room),
      }));
    }
    case "room":
      return roomView(await roomOf(args.roomId));
    case "quit":
      quitting = true;
      return null;
    default:
      throw new Error(`unknown op ${op}`); // parseDriverRequest refuses it first
  }
}

const out = (line: string) => new Promise<void>((r) => process.stdout.write(line, () => r()));

async function quit(code: number): Promise<never> {
  await shutdown().catch(() => "");
  process.exit(code);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  let req: { id: number | string; op: string; args: Record<string, string> };
  try {
    req = parseDriverRequest(line);
  } catch (e) {
    await out(encodeDriverReply((e as { id?: number | string | null }).id ?? null, false, e));
    continue;
  }
  try {
    const result = await handle(req.op, req.args);
    say(`${req.op}: ok`);
    await out(encodeDriverReply(req.id, true, result));
  } catch (e) {
    say(`${req.op}: ${e instanceof Error ? e.message : String(e)}`);
    console.error(`persona op ${req.op} failed:`, e); // into chat.log, with the stack
    await out(encodeDriverReply(req.id, false, e));
  }
  if (quitting) break;
}
// quit, or stdin closed (the test ended): write the store and go
await quit(0);

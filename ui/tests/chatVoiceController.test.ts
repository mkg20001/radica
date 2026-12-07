import test from "node:test";
import assert from "node:assert/strict";
import { createChatVoiceController, type ChatVoiceControllerDeps } from "../src/chatVoiceController.ts";
import { durable } from "../src/durable.ts";
import { writeWalkieEnabled, type WalkieStore } from "../src/walkieTalkie.ts";

test("walkie-talkie: a setting restored after construction is applied on durable.ready", async () => {
  const map = new Map<string, string>();
  const store: WalkieStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
  const attrs: Record<string, string> = {};
  const walkieBtn = { classList: { toggle() {} }, setAttribute: (k: string, v: string) => void (attrs[k] = v) };
  const deps = { store, elements: { walkieBtn }, hasConversation: () => false } as unknown as ChatVoiceControllerDeps;

  const voice = createChatVoiceController(deps);
  assert.equal(voice.isEnabled(), false);

  writeWalkieEnabled(store, true); // what the node brings back at sign-in
  await durable.start("alice");
  await durable.ready;

  assert.equal(voice.isEnabled(), true);
  assert.equal(attrs["aria-pressed"], "true");
});

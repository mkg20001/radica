import test from "node:test";
import assert from "node:assert/strict";
import {
  loadMailStore,
  saveMailStore,
  filterMailMessages,
  getUnreadMailCount,
  sendMailMessage,
  saveDraftMessage,
  deleteMailMessage,
  setMailReadStatus,
  formatMailDate,
  buildReplyDraft,
  isValidMailAddress,
  normalizeMailAddress,
  loadMailContacts,
  saveMailContact,
  deleteMailContact,
  resolveRecipientAddress,
  parseFmailContactInput,
  getRecipientSuggestions,
  resolveMailAlias,
  syncFreenetMailInbox,
  ensureTokenRecordPublished,
  ensureInboxPublished,
  resolveFreemailSenderAddress,
  mailSenderKey,
  blockedMailSenders,
  blockMailSender,
  unblockMailSender,
  type MailMessage,
} from "../src/mailClient.ts";
import { deriveMailIdentity, encryptFreenetMailV1, initialInboxState, deriveInboxContract, unversionedWasm, INBOX_V1_CODE_HASH, TOKEN_RECORD_V1_CODE_HASH } from "../src/freenetMail.ts";
import { readFileSync } from "node:fs";
import { blake3 } from "@noble/hashes/blake3.js";
import { toBase58 } from "../src/whoiam.ts";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import type { FreenetMailIdentity } from "../src/freenetMail.ts";

const mockIdentity: FreenetMailIdentity = {
  alias: "alice",
  address: "111111111111111111111111111111111111",
  recoveryKey: "fmail-key-1:dummy",
  seeds: { mlDsaSeed: new Uint8Array(32), mlKemSeed: new Uint8Array(64) },
  dsaVk: new Uint8Array(32),
  kemEk: new Uint8Array(32),
};

test("isValidMailAddress: checks various address formats", () => {
  assert.equal(isValidMailAddress("welcome@freenet"), true);
  assert.equal(isValidMailAddress("support@official"), true);
  assert.equal(isValidMailAddress("bob@111111111111111111111111111111111111"), true);
  assert.equal(isValidMailAddress("111111111111111111111111111111111111"), true);
  assert.equal(isValidMailAddress("invalid address"), false);
  assert.equal(isValidMailAddress("bob@short"), false);
  assert.equal(isValidMailAddress(""), false);
});

test("normalizeMailAddress: extracts address from angle brackets", () => {
  assert.equal(normalizeMailAddress("Alice <alice@test36chars111111111111111111111111>"), "alice@test36chars111111111111111111111111");
  assert.equal(normalizeMailAddress("  bob@test  "), "bob@test");
});

test("loadMailStore: initializes empty store with welcome message if identity provided and avoids duplicates", () => {
  const pubkey = "test_user_pubkey_1";
  const store = loadMailStore(pubkey, mockIdentity);

  assert.equal(store.version, 1);
  assert.equal(store.messages.length, 1);
  assert.equal(store.messages[0].id, "welcome_radica_mail");
  assert.equal(store.messages[0].folder, "inbox");
  assert.equal(store.messages[0].subject.includes("Welcome to Radica Mail"), true);
  assert.equal(store.messages[0].read, false);

  // Calling again with identity does not create duplicate welcome message
  const store2 = loadMailStore(pubkey, mockIdentity);
  assert.equal(store2.messages.length, 1);
  assert.equal(store2.messages[0].id, "welcome_radica_mail");

  // Even if user deletes the welcome message, it does not regenerate on subsequent load
  store2.messages = [];
  saveMailStore(pubkey, store2);
  const store3 = loadMailStore(pubkey, mockIdentity);
  assert.equal(store3.messages.length, 0);
});

test("sendMailMessage: stores in sent folder and handles self-send to inbox", async () => {
  const pubkey = "test_user_pubkey_2";
  loadMailStore(pubkey, mockIdentity);

  // Send to someone else (different address)
  const res1 = await sendMailMessage(
    pubkey,
    mockIdentity,
    "bob@22222222222222222222222222222222222222222222",
    "Hello Bob",
    "Meeting at noon"
  );
  assert.equal(res1.success, true);
  assert.equal(res1.message?.folder, "sent");

  // Send to self
  const res2 = await sendMailMessage(
    pubkey,
    mockIdentity,
    `alice@${mockIdentity.address}`,
    "Note to self",
    "Remember to backup keys"
  );
  assert.equal(res2.success, true);

  const updated = loadMailStore(pubkey);
  const inboxMails = updated.messages.filter((m) => m.folder === "inbox");
  const sentMails = updated.messages.filter((m) => m.folder === "sent");

  // Inbox should have welcome + note to self
  assert.equal(inboxMails.length, 2);
  // Sent should have hello bob + note to self
  assert.equal(sentMails.length, 2);
});

test("saveDraftMessage: creates and updates drafts", () => {
  const pubkey = "test_user_pubkey_3";
  const draft = saveDraftMessage(pubkey, mockIdentity, "charlie@test", "Draft title", "Draft content");
  assert.equal(draft.folder, "drafts");

  // Update existing draft
  const updated = saveDraftMessage(pubkey, mockIdentity, "charlie@test", "Updated title", "Updated content", draft.id);
  assert.equal(updated.id, draft.id);
  assert.equal(updated.subject, "Updated title");

  const store = loadMailStore(pubkey);
  const drafts = store.messages.filter((m) => m.folder === "drafts");
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].subject, "Updated title");
});

test("deleteMailMessage and setMailReadStatus: modify mail state correctly", () => {
  const pubkey = "test_user_pubkey_4";
  const store = loadMailStore(pubkey, mockIdentity);
  const welcomeId = store.messages[0].id;

  assert.equal(getUnreadMailCount(store.messages), 1);

  // Mark as read
  setMailReadStatus(pubkey, welcomeId, true);
  const storeAfterRead = loadMailStore(pubkey);
  assert.equal(storeAfterRead.messages[0].read, true);
  assert.equal(getUnreadMailCount(storeAfterRead.messages), 0);

  // Delete message
  deleteMailMessage(pubkey, welcomeId);
  const storeAfterDelete = loadMailStore(pubkey);
  assert.equal(storeAfterDelete.messages.length, 0);
});

test("syncFreenetMailInbox: a message deleted locally does not come back on the next sync", async () => {
  const pubkey = "test_user_pubkey_5";
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(11));
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(22));

  const { deltaJson } = encryptFreenetMailV1(bob.kemEk, alice.dsaSk, alice.dsaVk, bob.inboxAddress, "Hi", "hello", alice.alias);
  const wireMsg = JSON.parse(deltaJson).AddMessages.messages[0];
  const rawState = new TextEncoder().encode(JSON.stringify({ messages: [wireMsg] }));
  const freenet = { getByInstance: async () => rawState };

  const first = await syncFreenetMailInbox(pubkey, bob, freenet);
  assert.equal(first.newCount, 1);
  const inboxId = loadMailStore(pubkey).messages.find((m) => m.folder === "inbox")!.id;

  deleteMailMessage(pubkey, inboxId);
  assert.equal(loadMailStore(pubkey).messages.some((m) => m.id === inboxId), false);

  // same network state as a user hitting Refresh again: the contract still holds the message
  const second = await syncFreenetMailInbox(pubkey, bob, freenet);
  assert.equal(second.newCount, 0);
  assert.equal(loadMailStore(pubkey).messages.some((m) => m.id === inboxId), false);
});

test("mailSenderKey: the inbox id after the @, or nothing for a local address", () => {
  const id = deriveMailIdentity("alice", new Uint8Array(32).fill(11)).inboxAddress;
  assert.equal(mailSenderKey(`alice@${id}`), id);
  assert.equal(mailSenderKey(`other-alias@${id}`), id); // the alias is free text; the inbox names the sender
  assert.equal(mailSenderKey(`Alice <alice@${id}>`), id);
  assert.equal(mailSenderKey(id), id);
  assert.equal(mailSenderKey("welcome@freenet"), "");
  assert.equal(mailSenderKey("radica@official"), "");
  assert.equal(mailSenderKey(""), "");
});

test("blocking a sender removes their inbox mail, stops later mail, and unblocking brings it back", async () => {
  const pubkey = "test_user_pubkey_block";
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(11));
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(22));
  const { deltaJson } = encryptFreenetMailV1(bob.kemEk, alice.dsaSk, alice.dsaVk, bob.inboxAddress, "Hi", "hello", alice.alias);
  const wireMsg = JSON.parse(deltaJson).AddMessages.messages[0];
  const freenet = { getByInstance: async () => new TextEncoder().encode(JSON.stringify({ messages: [wireMsg] })) };

  assert.equal((await syncFreenetMailInbox(pubkey, bob, freenet)).newCount, 1);
  const from = loadMailStore(pubkey).messages.find((m) => m.folder === "inbox" && m.fromAddress.startsWith("alice@"))!.fromAddress; // not the welcome mail

  assert.equal(blockMailSender(pubkey, from), 1); // the one inbox message is removed
  assert.equal(loadMailStore(pubkey).messages.some((m) => m.folder === "inbox" && m.fromAddress === from), false);
  assert.equal(loadMailStore(pubkey).messages.some((m) => m.fromAddress === "welcome@official"), true); // others stay
  assert.deepEqual(blockedMailSenders(pubkey), [mailSenderKey(from)]);
  assert.equal(blockMailSender(pubkey, from), 0); // blocking twice is harmless and lists the sender once
  assert.equal(blockedMailSenders(pubkey).length, 1);

  // the contract still holds the message, but a blocked sender is not stored again
  assert.equal((await syncFreenetMailInbox(pubkey, bob, freenet)).newCount, 0);

  unblockMailSender(pubkey, mailSenderKey(from));
  assert.deepEqual(blockedMailSenders(pubkey), []);
  assert.equal((await syncFreenetMailInbox(pubkey, bob, freenet)).newCount, 1); // back on the next sync
});

test("blockMailSender: a local address (no inbox id) cannot be blocked", () => {
  assert.equal(blockMailSender("test_user_pubkey_block2", "welcome@freenet"), null);
  assert.deepEqual(blockedMailSenders("test_user_pubkey_block2"), []);
});

test("ensureTokenRecordPublished: publishes a missing record, updates an existing one, never throws", async () => {
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(11));
  const json = JSON.stringify({ tokens_by_tier: {} });
  const calls: string[] = [];
  const mk = (held: boolean, fail = false) => ({
    appContract: async () => (held ? new Uint8Array([1]) : null),
    putAppContract: async (_k: unknown, code: Uint8Array, params: Uint8Array, state: Uint8Array) => {
      if (fail) throw new Error("node busy");
      calls.push(`put:${code.length}:${params.length > 0}:${new TextDecoder().decode(state)}`);
    },
    updateAppContract: async (_k: unknown, state: Uint8Array) => void calls.push(`update:${new TextDecoder().decode(state)}`),
    tokenRecordCode: async () => new Uint8Array(7),
  });

  assert.equal(await ensureTokenRecordPublished(mk(false), alice.dsaVk, json), null);
  assert.deepEqual(calls, [`put:7:true:${json}`]); // not on the network yet: published with its code, params and the token
  calls.length = 0;
  assert.equal(await ensureTokenRecordPublished(mk(true), alice.dsaVk, json), null);
  assert.deepEqual(calls, [`update:${json}`]); // already there: the new token is merged in
  assert.match((await ensureTokenRecordPublished(mk(false, true), alice.dsaVk, json))!, /node busy/); // a refusal is a note, not an exception
  assert.equal(await ensureTokenRecordPublished({}, alice.dsaVk, json), null); // no client: nothing to do
});

test("filterMailMessages: searches and sorts messages", () => {
  const messages: MailMessage[] = [
    {
      id: "1",
      from: "Alice <alice@test>",
      fromAddress: "alice@test",
      to: "bob@test",
      subject: "Project Update",
      content: "Everything is going well",
      timestamp: 1000,
      read: true,
      folder: "inbox",
    },
    {
      id: "2",
      from: "Charlie <charlie@test>",
      fromAddress: "charlie@test",
      to: "bob@test",
      subject: "Lunch tomorrow",
      content: "Let's grab pizza",
      timestamp: 2000,
      read: false,
      folder: "inbox",
    },
  ];

  const filtered = filterMailMessages(messages, "inbox", "pizza");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "2");

  // Sorted newest first
  const allInbox = filterMailMessages(messages, "inbox");
  assert.equal(allInbox[0].id, "2");
  assert.equal(allInbox[1].id, "1");
});

test("buildReplyDraft: sets up reply headers and quotes body", () => {
  const original: MailMessage = {
    id: "msg_original",
    from: "Alice <alice@test>",
    fromAddress: "alice@test",
    to: "me@test",
    subject: "Greetings",
    content: "Line 1\nLine 2",
    timestamp: 1700000000000,
    read: true,
    folder: "inbox",
  };

  const reply = buildReplyDraft(original);
  assert.equal(reply.to, "alice@test");
  assert.equal(reply.subject, "Re: Greetings");
  assert.equal(reply.content.includes("> Line 1\n> Line 2"), true);
});

test("formatMailDate: formats today and past dates gracefully", () => {
  const now = Date.now();
  const formattedToday = formatMailDate(now);
  assert.equal(typeof formattedToday, "string");
  assert.equal(formattedToday.length > 0, true);

  const past = new Date(2020, 0, 1).getTime();
  const formattedPast = formatMailDate(past);
  assert.equal(formattedPast.includes("2020"), true);
});

test("resolveMailAlias: cleans profile name, rejects raw base58, allows custom handle", () => {
  const pk = "464b576da4cc5bcf31febd41a863ac251d04824c19f1786b24ca6620accc53b";
  const rawBase58 = "5jQAw8QEzaWvC1ZZKnjQwgv7dtCZ9X8vHjTheCRBBygN";

  // From profile display name
  assert.equal(resolveMailAlias(pk, rawBase58, "Scobru"), "scobru");
  assert.equal(resolveMailAlias(pk, rawBase58, "Alice Wonderland"), "alice_wonderland");

  // Fallback when name is default "Persona @..."
  assert.equal(resolveMailAlias(pk, rawBase58, "Persona @5jQAw8"), "user_464b57");
  assert.equal(resolveMailAlias(pk, rawBase58, ""), "user_464b57");
});

test("contacts & address book: saves, loads, deletes, and resolves contacts", async () => {
  const pk = "user_contacts_test";
  const aliceAddr = "alice@33333333333333333333333333333333333333333333";

  // Initially empty
  assert.equal(loadMailContacts(pk).length, 0);

  // Save contact
  saveMailContact(pk, {
    name: "Alice",
    address: aliceAddr,
    handle: "@alice",
  });

  const list = loadMailContacts(pk);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Alice");
  assert.equal(list[0].address, aliceAddr);

  // Resolve by exact address
  const res1 = resolveRecipientAddress(aliceAddr, list);
  assert.equal(res1?.address, aliceAddr);

  // Resolve by name
  const res2 = resolveRecipientAddress("Alice", list);
  assert.equal(res2?.address, aliceAddr);

  // Resolve by @handle
  const res3 = resolveRecipientAddress("@alice", list);
  assert.equal(res3?.address, aliceAddr);

  // Resolve with known peers
  const knownPeers = {
    bob_pk: {
      display_name: "Bob",
      fmail_address: "bob@22222222222222222222222222222222222222222222",
    },
  };
  const res4 = resolveRecipientAddress("Bob", list, knownPeers);
  assert.equal(res4?.address, "bob@22222222222222222222222222222222222222222222");

  // Autocomplete suggestions
  const suggestions = getRecipientSuggestions("al", mockIdentity, list, knownPeers);
  assert.equal(suggestions.some((s) => s.displayName === "Alice"), true);

  // Send mail to contact by name
  const sendRes = await sendMailMessage(pk, mockIdentity, "Alice", "Hi Alice", "Test content");
  assert.equal(sendRes.success, true);
  assert.equal(sendRes.message?.to, aliceAddr);

  // Delete contact
  deleteMailContact(pk, aliceAddr);
  assert.equal(loadMailContacts(pk).length, 0);
});

test("isValidMailAddress & parseFmailContactInput: supports Freenet Mail contact tokens", async () => {
  const fmailToken = "AceZGzqQkPb5aH4qh6GkUzwh9BSCNcftEiWwd5e3YtGs";
  const aliasToken = `scobru@${fmailToken}`;

  // Address validation
  assert.equal(isValidMailAddress(fmailToken), true);
  assert.equal(isValidMailAddress(aliasToken), true);
  assert.equal(isValidMailAddress("scobru@0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"), true);

  // Parsing contact inputs
  const p1 = parseFmailContactInput(fmailToken, "Scobru");
  assert.deepEqual(p1, { name: "Scobru", address: fmailToken });

  const p2 = parseFmailContactInput(aliasToken);
  assert.deepEqual(p2, { name: "scobru", address: aliasToken });

  const p3 = parseFmailContactInput(`Scobru Friend <${aliasToken}>`);
  assert.deepEqual(p3, { name: "Scobru Friend", address: aliasToken });

  // Direct recipient resolution without pre-saving
  const resolved = resolveRecipientAddress(aliasToken);
  assert.equal(resolved?.address, aliasToken);
  assert.equal(resolved?.displayName, "scobru");

  // Send mail directly to Freenet Mail token
  const pk = "test_user_fmail_token_send";
  const sendRes = await sendMailMessage(pk, mockIdentity, aliasToken, "Hello via Token", "Test body");
  assert.equal(sendRes.success, true);
  assert.equal(sendRes.message?.to, aliasToken);

  // Check that contact was auto-saved
  const contacts = loadMailContacts(pk);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].address, aliasToken);
  assert.equal(contacts[0].name, "scobru");
});

test("sendMailMessage to native contract: passes sender inboxAddress so native Freemail can reply", async () => {
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(0x77));
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(0x88));
  const alicePubkey = "77".repeat(32);

  let capturedDelta: any = null;
  const mockFreenet = {
    getByInstance: async () =>
      new TextEncoder().encode(
        JSON.stringify({
          owner_ek_bytes: Array.from(bob.kemEk),
          settings: { minimum_tier: "Min10" },
          messages: [],
        })
      ),
    updateRawRelatedStateAndDelta: async (_key: any, _relBytes: any, _allocBytes: any, deltaBytes: Uint8Array) => {
      capturedDelta = JSON.parse(new TextDecoder().decode(deltaBytes));
    },
  };

  const res = await sendMailMessage(
    alicePubkey,
    alice,
    bob.inboxAddress,
    "Hello Native Freemail",
    "Body message",
    undefined,
    {},
    mockFreenet
  );

  assert.equal(res.success, true);
  assert.ok(capturedDelta);
  const wireMsg = capturedDelta.AddMessages.messages[0];
  const { decryptFreenetMailV1 } = await import("../src/freenetMail.ts");
  const decrypted = decryptFreenetMailV1(bob.kemDk, new Uint8Array(wireMsg.content));
  assert.ok(decrypted);
  // Sender 'from' must be Alice's inboxAddress (native Freemail reply token)
  assert.equal(decrypted.from, alice.inboxAddress);

  // resolveFreemailSenderAddress handles bare inbox address without creating duplicate <inbox>@<inbox>
  const resolved = resolveFreemailSenderAddress(decrypted.from, wireMsg.sender_vk);
  assert.equal(resolved.fromAddress, `user@${alice.inboxAddress}`);
});

test("contacts: adding and removing contacts from address book", () => {
  const pk = "test_user_contacts_crud";
  const contact1 = { name: "Alice PostQuantum", address: "alice@111111111111111111111111111111111111" };
  const contact2 = { name: "Bob Freemail", address: "bob@22222222222222222222222222222222222222222222" };
  const contact3 = { name: "Carol Token", address: "AceZGzqQkPb5aH4qh6GkUzwh9BSCNcftEiWwd5e3YtGs" };

  // Initial is empty
  assert.equal(loadMailContacts(pk).length, 0);

  // Add 3 contacts
  saveMailContact(pk, contact1);
  saveMailContact(pk, contact2);
  saveMailContact(pk, contact3);

  let current = loadMailContacts(pk);
  assert.equal(current.length, 3);
  assert.equal(current[0].name, "Alice PostQuantum");
  assert.equal(current[1].name, "Bob Freemail");
  assert.equal(current[2].name, "Carol Token");

  // Remove contact 2
  deleteMailContact(pk, contact2.address);
  current = loadMailContacts(pk);
  assert.equal(current.length, 2);
  assert.ok(!current.some((c) => c.address === contact2.address));
  assert.ok(current.some((c) => c.address === contact1.address));
  assert.ok(current.some((c) => c.address === contact3.address));

  // Remove contact 1
  deleteMailContact(pk, contact1.address);
  current = loadMailContacts(pk);
  assert.equal(current.length, 1);
  assert.equal(current[0].address, contact3.address);

  // Remove contact 3
  deleteMailContact(pk, contact3.address);
  current = loadMailContacts(pk);
  assert.equal(current.length, 0);
});

test("initialInboxState: the owner signs STATE_UPDATE || ek || settings JSON || µs time, as the v1 inbox checks", () => {
  // the bytes were also run through freenet/mail's contracts/inbox `validate_state` (Valid; a tampered copy refused)
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(11));
  const now = new Date("2026-11-18T12:00:00.123Z");
  const state = JSON.parse(new TextDecoder().decode(initialInboxState(alice, now)));
  assert.deepEqual(state.messages, []);
  assert.equal(state.last_update, "2026-11-18T12:00:00.123Z");
  assert.equal(JSON.stringify(state.settings), '{"minimum_tier":"Min10","max_age_secs":31536000,"allow_verified_skip_token":false}');
  assert.deepEqual(state.owner_ek_bytes, Array.from(alice.kemEk));
  const settings = new TextEncoder().encode(JSON.stringify(state.settings));
  const ts = new Uint8Array(8);
  new DataView(ts.buffer).setBigInt64(0, 1_795_003_200_123_000n);
  const payload = new Uint8Array([168, 7, 13, 64, 168, 123, 142, 215, ...alice.kemEk, ...settings, ...ts]);
  assert.ok(ml_dsa65.verify(Uint8Array.from(state.inbox_signature), payload, alice.dsaVk));
});

test("syncFreenetMailInbox: no inbox on the network yet, so it PUTs the signed empty inbox", async () => {
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(11));
  const puts: { params: Uint8Array; state: Uint8Array }[] = [];
  const freenet = {
    appContract: async () => null,
    inboxCode: async () => new Uint8Array([0, 97, 115, 109]),
    putAppContract: async (_k: unknown, _code: Uint8Array, params: Uint8Array, state: Uint8Array) => void puts.push({ params, state }),
  };
  assert.deepEqual(await syncFreenetMailInbox("pk-alice", alice, freenet), { newCount: 0 });
  assert.equal(puts.length, 1);
  assert.deepEqual(puts[0].params, deriveInboxContract(alice.dsaVk).paramsBytes);
  assert.equal(JSON.parse(new TextDecoder().decode(puts[0].state)).messages.length, 0);

  const refused = { ...freenet, putAppContract: async () => { throw new Error("node busy"); } };
  assert.match((await syncFreenetMailInbox("pk-alice", alice, refused)).error!, /node busy/);
  assert.equal(await ensureInboxPublished({}, alice), null); // no client: nothing to do
});

test("unversionedWasm: the PUT sends the code whose hash is the one every inbox address is derived from", () => {
  // Freenet Mail ships these files versioned (version, code hash, code): sent whole, they hash to another contract
  for (const [file, hash] of [["freenet_email_inbox", INBOX_V1_CODE_HASH], ["freenet_token_allocation_record", TOKEN_RECORD_V1_CODE_HASH]]) {
    const bytes = new Uint8Array(readFileSync(new URL(`../src/wasm/${file}.wasm`, import.meta.url)));
    assert.notEqual(toBase58(blake3(bytes)), hash);
    assert.equal(toBase58(blake3(unversionedWasm(bytes))), hash, file);
  }
  const raw = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  assert.equal(unversionedWasm(raw), raw); // plain WASM is left alone
});

test("syncFreenetMailInbox: a GET that fails (timeout) still publishes the inbox and reports the error", async () => {
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(11));
  let puts = 0;
  const freenet = {
    appContract: async () => { throw new Error("timed out"); },
    inboxCode: async () => new Uint8Array([0, 0x61, 0x73, 0x6d]),
    putAppContract: async () => void puts++,
  };
  const r = await syncFreenetMailInbox("pk-alice", alice, freenet);
  assert.equal(puts, 1);
  assert.match(r.error!, /timed out/);
});

test("sendMailMessage: a 36-char Freenet Mail v2 address is refused with a clear note, not filed as sent", async () => {
  const pubkey = "test_user_v2_refused";
  const res = await sendMailMessage(pubkey, mockIdentity, "bob@" + "2".repeat(36), "Hi", "Body");
  assert.equal(res.success, false);
  assert.match(res.error!, /v2 address/);
  assert.equal(loadMailStore(pubkey, mockIdentity).messages.filter((m) => m.folder === "sent").length, 0);
  // my own v2 address still reaches my inbox (self-send stays local)
  assert.equal((await sendMailMessage(pubkey, mockIdentity, `alice@${mockIdentity.address}`, "Me", "Note")).success, true);
});

test("syncFreenetMailInbox: rejects forged/invalid ML-DSA-65 signatures and binds sender_vk over forged inner from", async () => {
  const pubkey = "test_user_sig_verify";
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(0x31));
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(0x32));
  const { deltaJson } = encryptFreenetMailV1(
    bob.kemEk,
    alice.dsaSk,
    alice.dsaVk,
    "bob@11111111111111111111111111111111111111111111",
    "Spoofed From",
    "Body",
    "admin@official",
  );
  const validWire = JSON.parse(deltaJson).AddMessages.messages[0];

  // Tampered signature must be rejected
  const badSig = { ...validWire, signature: [...validWire.signature.slice(0, -1), (validWire.signature.at(-1)! ^ 1)] };
  const missingSig = { ...validWire, signature: [] };
  const freenetBad = { getByInstance: async () => new TextEncoder().encode(JSON.stringify({ messages: [badSig, missingSig] })) };
  assert.equal((await syncFreenetMailInbox(pubkey, bob, freenetBad)).newCount, 0);

  // Valid signature with spoofed inner "admin@official" still binds @<inbox> to alice's sender_vk
  const freenetOk = { getByInstance: async () => new TextEncoder().encode(JSON.stringify({ messages: [validWire] })) };
  assert.equal((await syncFreenetMailInbox(pubkey, bob, freenetOk)).newCount, 1);
  const stored = loadMailStore(pubkey).messages.find((m) => m.subject === "Spoofed From")!;
  assert.equal(stored.fromAddress, `admin@${alice.inboxAddress}`);
  assert.equal(mailSenderKey(stored.fromAddress), alice.inboxAddress);
});

test("normalizeMailAddress: accepts valid 3- or 6-word BIP-39 verify clause and rejects tampered verify words", () => {
  const alice = deriveMailIdentity("alice", new Uint8Array(32).fill(0x41));
  assert.equal(normalizeMailAddress(alice.contactCard), alice.inboxAddress);
  assert.equal(normalizeMailAddress(`${alice.inboxAddress} verify: ${alice.fingerprintShort}`), alice.inboxAddress);
  assert.equal(normalizeMailAddress(`${alice.inboxAddress} verify: notaword-bogus-fake`), "");
  assert.equal(normalizeMailAddress(`${alice.inboxAddress} verify: ${alice.fingerprintWords.slice(0, 2).join("-")}`), "");
});

// TASK-053: a fake node holding `mailbox/<me>`; `loaded` mimics `hasLoadedLog`
function fakeMailboxNode(pubkey: string, inbox: () => Promise<Uint8Array | null>) {
  const entries: { author: string; id: string; ts: number; body: string; sig: string }[] = [];
  const node = {
    loaded: false,
    refreshes: 0,
    entries,
    getByInstance: inbox,
    refreshLog: async () => void node.refreshes++,
    hasLoadedLog: (name: string) => node.loaded && name === `mailbox/${pubkey}`,
    mailboxEntries: () => entries,
    appends: 0,
    appendMailbox: async (bodies: { slot: string }[]) => {
      node.appends++;
      for (const body of bodies) {
        const i = entries.findIndex((e) => JSON.parse(e.body).slot === body.slot);
        const e = { author: pubkey, id: body.slot, ts: Date.now(), body: JSON.stringify(body), sig: "" };
        if (i >= 0) entries[i] = e;
        else entries.push(e);
      }
    },
  };
  return node;
}

test("syncFreenetMailInbox: folder sync runs even when the inbox is empty or unreadable", async () => {
  const { sealMailRecord, mailRecord } = await import("../src/mailSync.ts");
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(33));
  for (const [pubkey, inbox] of [
    ["pk-sync-empty", async () => new TextEncoder().encode(JSON.stringify({ messages: [] }))],
    ["pk-sync-throw", async () => { throw new Error("timed out"); }],
    ["pk-sync-null", async () => null],
  ] as const) {
    const node = fakeMailboxNode(pubkey, inbox);
    node.loaded = true;
    const remote: MailMessage = { id: "mail_remote_1", from: "bob", fromAddress: `bob@${bob.inboxAddress}`, to: "x@y", subject: "S", content: "C", timestamp: 5, read: true, folder: "sent" };
    const body = await sealMailRecord(bob, mailRecord("sent", remote));
    node.entries.push({ author: pubkey, id: body!.slot, ts: 5, body: JSON.stringify(body), sig: "" });
    const r = await syncFreenetMailInbox(pubkey, bob, node);
    assert.equal(r.foldersChanged, true, pubkey);
    assert.equal(node.refreshes, 1);
    assert.ok(loadMailStore(pubkey, bob).messages.some((m) => m.id === "mail_remote_1"), pubkey);
  }
});

test("syncFreenetMailInbox: local records are uploaded only after the mailbox log is loaded", async () => {
  const { openMailRecord } = await import("../src/mailSync.ts");
  const pubkey = "pk-sync-migrate";
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(44));
  const store = loadMailStore(pubkey, bob);
  store.messages.push({ id: "draft_old", from: "bob", fromAddress: "bob@x", to: "a@b", subject: "D", content: "draft", timestamp: 7, read: true, folder: "drafts" });
  saveMailStore(pubkey, store);
  saveMailContact(pubkey, { name: "Carol", address: `carol@${bob.inboxAddress}` });
  const node = fakeMailboxNode(pubkey, async () => null);

  const before = await syncFreenetMailInbox(pubkey, bob, node);
  assert.equal(node.entries.length, 0); // log not fetched yet: nothing merged, nothing uploaded
  assert.equal(before.foldersChanged, undefined);

  node.loaded = true;
  await syncFreenetMailInbox(pubkey, bob, node);
  const kinds = (await Promise.all(node.entries.map((e) => openMailRecord(bob, e, pubkey)))).map((r) => r && `${r.kind}:${r.id}`).sort();
  assert.ok(kinds.includes("drafts:draft_old"));
  assert.ok(kinds.includes(`contacts:carol@${bob.inboxAddress.toLowerCase()}`));
  const n = node.entries.length;
  await syncFreenetMailInbox(pubkey, bob, node); // up to date: no re-upload
  assert.equal(node.entries.length, n);
});

test("syncFreenetMailInbox: entries by another author in my mailbox log are ignored", async () => {
  const { sealMailRecord, mailRecord } = await import("../src/mailSync.ts");
  const pubkey = "pk-sync-foreign";
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(55));
  const node = fakeMailboxNode(pubkey, async () => null);
  node.loaded = true;
  const body = await sealMailRecord(bob, mailRecord("contacts", { name: "Mallory", address: "mallory@evil", addedAt: 1 }));
  node.entries.push({ author: "pk-mallory", id: body!.slot, ts: 1, body: JSON.stringify(body), sig: "" });
  await syncFreenetMailInbox(pubkey, bob, node);
  assert.equal(loadMailContacts(pubkey).some((c) => c.address === "mallory@evil"), false);
});

test("syncFreenetMailInbox: a first sync of many records is published in a bounded number of batches", async () => {
  const { PUBLISH_BATCH, SYNC_CAPS } = await import("../src/mailSync.ts");
  const pubkey = "pk-sync-batch";
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(55));
  const store = loadMailStore(pubkey, bob);
  for (let i = 0; i < 300; i++) {
    store.messages.push({ id: `mail_b${i}`, from: "bob", fromAddress: "bob@x", to: "a@b", subject: "S", content: "C", timestamp: i + 1, read: true, folder: "sent" });
  }
  saveMailStore(pubkey, store);
  const node = fakeMailboxNode(pubkey, async () => null);
  node.loaded = true;
  await syncFreenetMailInbox(pubkey, bob, node);
  assert.equal(node.entries.length, SYNC_CAPS.sent);
  assert.equal(node.appends, Math.ceil(SYNC_CAPS.sent / PUBLISH_BATCH));
});

test("contactNameFor: a saved contact's name replaces its address, other addresses stay as they are", async () => {
  const { contactNameFor } = await import("../src/mailClient.ts");
  const addr = "user@656oPP4XWZiuGKr3QLCcWn61pJWeVDtVXjK27X446437";
  const contacts = [
    { name: "Clover", address: addr, addedAt: 1 },
    { name: "  ", address: "nameless@AbbTkm2YaEEPUVFf9wxGXDAbZ1A1wH3UsvqQmeZQYzL", addedAt: 2 },
  ];
  assert.equal(contactNameFor(addr, contacts), "Clover");
  assert.equal(contactNameFor(`Someone <${addr}>`, contacts), "Clover");
  assert.equal(contactNameFor("nameless@AbbTkm2YaEEPUVFf9wxGXDAbZ1A1wH3UsvqQmeZQYzL", contacts), "");
  assert.equal(contactNameFor("other@6U86EJE8R5ai8E6qzbR5EADrPgZHaDd4YUR4KK9CsFRS", contacts), "");
  assert.equal(contactNameFor("", contacts), "");
});

test("syncFreenetMailInbox: a mailbox log nobody published yet (fetch keeps failing) still gets the first upload", async () => {
  const { EMPTY_LOG_AFTER_MISSES } = await import("../src/mailSync.ts");
  const pubkey = "pk-sync-never-published";
  const bob = deriveMailIdentity("bob", new Uint8Array(32).fill(66));
  saveMailContact(pubkey, { name: "Clover", address: `clover@${bob.inboxAddress}` });
  const node = fakeMailboxNode(pubkey, async () => null); // never loaded: every fetch times out
  for (let i = 1; i < EMPTY_LOG_AFTER_MISSES; i++) {
    await syncFreenetMailInbox(pubkey, bob, node);
    assert.equal(node.entries.length, 0, "no upload on the first miss");
  }
  await syncFreenetMailInbox(pubkey, bob, node);
  assert.ok(node.entries.length > 0, "uploaded once the log is treated as empty");

  // a log with entries already known is never treated as empty
  const pk2 = "pk-sync-known-entries";
  saveMailContact(pk2, { name: "Dan", address: `dan@${bob.inboxAddress}` });
  const node2 = fakeMailboxNode(pk2, async () => null);
  node2.entries.push({ author: pk2, id: "x", ts: 1, body: "{}", sig: "" });
  for (let i = 0; i < EMPTY_LOG_AFTER_MISSES + 1; i++) await syncFreenetMailInbox(pk2, bob, node2);
  assert.equal(node2.appends, 0);
});

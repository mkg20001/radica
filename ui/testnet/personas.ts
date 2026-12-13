// The local testnet's test people and what they write (TASK-093), shared by the seed (seed.ts) and the mock Viso
// (viso-mock/). Fixed seeds: every run, on every machine, gives the same keys, so a re-run finds its own data.
// Data only, plus pure helpers; nothing here talks to a node.
import * as ed from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

if (!ed.etc.sha512Sync) ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

/** Bump when PERSONAS / COMMUNITY / ACTIONS change: a testnet seeded with an older version is seeded again. */
export const SEED_VERSION = 1;

export type PersonaId = "alice" | "bob" | "carol" | "dave";

export interface Persona {
  id: PersonaId;
  name: string;
  bio: string;
  /** 32-byte ed25519 seed, hex: `personaSeed(id)` */
  seed: string;
  /** attested by the testnet's test PoH issuer (a "poh" log entry) */
  poh: boolean;
}

/** `sha256("radica-testnet-persona:" + id)`, hex: a fixed, reproducible ed25519 seed. */
export const personaSeed = (id: string): string => bytesToHex(sha256(new TextEncoder().encode(`radica-testnet-persona:${id}`)));

/** The persona's public key (hex) from its seed. */
export const personaPubkey = (seedHex: string): string => bytesToHex(ed.getPublicKey(ed.etc.hexToBytes(seedHex)));

const persona = (id: PersonaId, name: string, bio: string, poh: boolean): Persona => ({ id, name, bio, seed: personaSeed(id), poh });

export const PERSONAS: readonly Persona[] = [
  persona("alice", "Alice (testnet)", "Test persona on the local testnet. Likes gardening and long walks.", true),
  persona("bob", "Bob (testnet)", "Test persona on the local testnet. Bakes bread and fixes bikes.", true),
  persona("carol", "Carol (testnet)", "Test persona on the local testnet. Reads science fiction.", false),
  persona("dave", "Dave (testnet)", "Newcomer test persona: no proof of personhood yet.", false),
];

export const personaById = (id: string): Persona | undefined => PERSONAS.find((p) => p.id === id);

export interface CommunitySpec {
  slug: string;
  name: string;
  description: string;
  creator: PersonaId;
  /** who joins it (the creator is a member already) */
  members: PersonaId[];
}

export const COMMUNITY: CommunitySpec = {
  slug: "testnet_lounge",
  name: "Testnet Lounge",
  description: "A community on the local testnet, for trying communities out.",
  creator: "alice",
  members: ["bob", "carol"],
};

/** The community's id as `createCommunity` makes it. */
export const communityId = (slug: string): string => `c_${slug}`;

export interface PostSpec {
  /** stable name used by comments and likes: `<persona>-<n>` */
  key: string;
  author: PersonaId;
  caption: string;
  /** posted in COMMUNITY instead of the author's own feed only */
  community?: boolean;
}

export interface Actions {
  posts: PostSpec[];
  follows: [PersonaId, PersonaId][];
  comments: { by: PersonaId; post: string; text: string }[];
  likes: { by: PersonaId; post: string }[];
}

export const ACTIONS: Actions = {
  posts: [
    { key: "alice-1", author: "alice", caption: "Hello from the local testnet! The tomatoes in my garden are finally turning red." },
    { key: "alice-2", author: "alice", caption: "Took a long walk by the river today. The leaves are changing colour." },
    { key: "bob-1", author: "bob", caption: "Fresh sourdough out of the oven this morning. The crust came out just right." },
    { key: "bob-2", author: "bob", caption: "First post in the Testnet Lounge: what are you all testing today?", community: true },
    { key: "carol-1", author: "carol", caption: "Halfway through a classic science fiction novel about a desert planet. Recommendations welcome." },
    { key: "carol-2", author: "carol", caption: "Rainy afternoon, a cup of tea and a good book." },
    { key: "dave-1", author: "dave", caption: "Hi everyone, I am new here. Just looking around for now." },
    { key: "dave-2", author: "dave", caption: "Is there a good place to learn about decentralised networks?" },
  ],
  follows: [
    ["alice", "bob"],
    ["bob", "alice"],
    ["carol", "alice"],
    ["carol", "bob"],
    ["dave", "alice"],
  ],
  comments: [
    { by: "bob", post: "alice-1", text: "Nice! Mine are still green." },
    { by: "carol", post: "alice-1", text: "Save some seeds for next year." },
    { by: "alice", post: "bob-1", text: "That looks delicious." },
  ],
  likes: [
    { by: "bob", post: "alice-1" },
    { by: "carol", post: "alice-1" },
    { by: "dave", post: "alice-1" },
    { by: "carol", post: "bob-1" },
  ],
};

/** Every text the seed publishes (names, bios, community, captions, comments): what the demo-data checks read. */
export const allSeedTexts = (): string[] => [
  ...PERSONAS.flatMap((p) => [p.name, p.bio]),
  COMMUNITY.name,
  COMMUNITY.description,
  ...ACTIONS.posts.map((p) => p.caption),
  ...ACTIONS.comments.map((c) => c.text),
];

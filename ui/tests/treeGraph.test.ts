import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTreeGraph,
  computeNetworkTreeStage,
  layoutCanopyBoughs,
  renderTreeInspectorHtml,
  renderTreeSvg,
  type TreePeerInput,
} from "../src/treeGraph.ts";
import type { Community, Post } from "../src/types.ts";
import { releaseTreePosts } from "../src/freetunes.ts";

const ME = "aa".repeat(32);
const ALICE = "bb".repeat(32);
const BOB = "cc".repeat(32);
const STRANGER = "dd".repeat(32);
const NOW = 1_760_000_000_000;
const HOUR = 3_600_000;

function makePost(overrides: Partial<Post> & { id: string; author: string }): Post {
  return {
    category: "thought",
    caption: "Hello Freenet",
    timestamp: NOW - 2 * HOUR,
    sig: "sig",
    likes: {},
    comments: {},
    ...overrides,
  };
}

const COMM: Community = {
  id: "c_freenet",
  name: "Freenet Builders",
  slug: "freenet",
  description: "Decentralized apps and WASM contracts",
  created_at: NOW - 200 * HOUR,
  creator: ALICE,
  moderators: [ALICE],
  members: [ME, ALICE, BOB],
  deleted_post_ids: [],
  sig: "sig",
};

const PEERS: TreePeerInput[] = [
  { pubkey: ME, name: "You", trustTier: 1, postCount: 1, commentCount: 1, linfaTotal: 25, fresh: true, joinedAt: NOW - 150 * HOUR },
  { pubkey: ALICE, name: "Alice", trustTier: 1, postCount: 2, commentCount: 2, linfaTotal: 80, fresh: true, joinedAt: NOW - 180 * HOUR, supporter: true },
  { pubkey: BOB, name: "Bob", trustTier: 2, postCount: 1, commentCount: 1, linfaTotal: 18, fresh: false, joinedAt: NOW - 80 * HOUR },
  { pubkey: STRANGER, name: "<script>alert(1)</script>", trustTier: 0, postCount: 1, commentCount: 0, linfaTotal: 2, fresh: false, joinedAt: NOW - 20 * HOUR },
];

const POSTS: Post[] = [
  makePost({
    id: "p1",
    author: ALICE,
    community_id: "c_freenet",
    caption: "Launching Living Tree on Radica #radica",
    timestamp: NOW - 100 * HOUR,
    likes: {
      [ME]: { liked: true, ts: NOW - 90 * HOUR, sig: "s" },
      [BOB]: { liked: true, ts: NOW - 85 * HOUR, sig: "s" },
    },
    comments: {
      [`${ME}:c1`]: { id: "c1", post_id: "p1", author: ME, text: "Looks alive!", timestamp: NOW - 80 * HOUR, sig: "s" },
      [`${BOB}:c2`]: { id: "c2", post_id: "p1", author: BOB, text: "Nice leaves", timestamp: NOW - 5 * HOUR, sig: "s" },
    },
  }),
  makePost({
    id: "p2",
    author: BOB,
    category: "moment",
    caption: "Sunset moment",
    timestamp: NOW - 40 * HOUR,
    comments: {
      [`${ALICE}:c3`]: { id: "c3", post_id: "p2", author: ALICE, text: "<b>Bold reply</b>", timestamp: NOW - 2 * HOUR, sig: "s" },
    },
  }),
  makePost({
    id: "p3",
    author: STRANGER,
    category: "event",
    caption: "Newcomer meetup",
    timestamp: NOW - 10 * HOUR,
  }),
];

test("treeGraph: network stage evolves monotonically as users, communities, posts, and comments grow", () => {
  const s0 = computeNetworkTreeStage(0, 0, 0, 0);
  const s1 = computeNetworkTreeStage(3, 2, 2, 1);
  const s2 = computeNetworkTreeStage(25, 80, 120, 6);
  const s3 = computeNetworkTreeStage(120, 400, 900, 25);

  assert.equal(s0.name, "Seed");
  assert.ok(s1.index >= s0.index);
  assert.ok(s2.index > s1.index);
  assert.ok(s3.index >= s2.index);
  assert.ok(s3.trunkHeight > s0.trunkHeight);
  assert.ok(s3.trunkGirth > s0.trunkGirth);
  assert.equal(s3.name, "Ancient Yggdrasil");
});

test("treeGraph: builds boughs, post branches, comment leaves, and tiered underground roots", () => {
  const model = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    now: NOW,
  });

  assert.equal(model.stats.users, 4);
  assert.equal(model.stats.posts, 3);
  assert.equal(model.stats.comments, 3);
  assert.equal(model.stats.likes, 2);

  const p1 = model.posts.find((p) => p.id === "p1");
  assert.ok(p1, "p1 branch present");
  assert.equal(p1.leaves.length, 2);
  assert.equal(p1.hasBloom, true, "p1 has >= 3 likes+comments so it blooms");

  const meRoot = model.roots.find((r) => r.pubkey === ME);
  const aliceRoot = model.roots.find((r) => r.pubkey === ALICE);
  const bobRoot = model.roots.find((r) => r.pubkey === BOB);
  const strangerRoot = model.roots.find((r) => r.pubkey === STRANGER);

  assert.ok(meRoot?.isMe);
  assert.equal(aliceRoot?.trustTier, 1);
  assert.equal(bobRoot?.trustTier, 2);
  assert.equal(strangerRoot?.trustTier, 0);
  assert.ok((aliceRoot?.y ?? 0) < (bobRoot?.y ?? 0) + 100);
});

test("treeGraph: timeProgress filters historical state and shrinks the tree", () => {
  const early = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 0.1,
    now: NOW,
  });
  const mid = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 0.5,
    now: NOW,
  });
  const full = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 1,
    now: NOW,
  });

  assert.ok(early.stats.posts <= mid.stats.posts);
  assert.ok(mid.stats.posts <= full.stats.posts);
  assert.ok(early.stage.trunkHeight < full.stage.trunkHeight, "trunk height grows with timeProgress");
  assert.ok(early.stage.trunkGirth < full.stage.trunkGirth, "trunk girth expands with timeProgress");
});

test("treeGraph: genesis community from years ago does not distort recent post timeline, and same-ts posts sprout progressively", () => {
  const ancientComm: Community = {
    ...COMM,
    id: "c_ancient",
    created_at: 1710000000000, // March 2024 genesis date
  };

  const sameTsPosts: Post[] = [
    makePost({ id: "st1", author: ALICE, timestamp: NOW - 5000, caption: "Post one" }),
    makePost({ id: "st2", author: ALICE, timestamp: NOW - 5000, caption: "Post two" }),
    makePost({ id: "st3", author: ALICE, timestamp: NOW - 5000, caption: "Post three" }),
    makePost({ id: "st4", author: ALICE, timestamp: NOW - 5000, caption: "Post four" }),
  ];

  const t01 = buildTreeGraph({
    posts: sameTsPosts,
    communities: [ancientComm],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 0.05,
    now: NOW,
  });
  const t04 = buildTreeGraph({
    posts: sameTsPosts,
    communities: [ancientComm],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 0.40,
    now: NOW,
  });
  const t08 = buildTreeGraph({
    posts: sameTsPosts,
    communities: [ancientComm],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 0.80,
    now: NOW,
  });
  const t10 = buildTreeGraph({
    posts: sameTsPosts,
    communities: [ancientComm],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    timeProgress: 1.0,
    now: NOW,
  });

  // Timeline must not be anchored in 2024 (should be around NOW, within recent hours/days)
  assert.ok(t01.minTs >= NOW - 24 * 3600_000, "minTs reflects recent activity, not ancient 2024 genesis date");
  // Posts sprout progressively across growth
  assert.equal(t01.posts.length, 0, "at seed start, posts have not sprouted yet");
  assert.ok(t04.posts.length >= 1, "at 40%, earlier posts have sprouted");
  assert.ok(t08.posts.length >= t04.posts.length, "at 80%, more posts have sprouted");
  assert.equal(t10.posts.length, 4, "at 100%, all posts are fully visible");
});

test("treeGraph: scope, communityFilter, searchQuery, and sapLinks work as expected", () => {
  const followingOnly = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    scope: "following",
    now: NOW,
  });
  assert.equal(followingOnly.stats.users, 2, "only ME and ALICE (tier 1)");
  assert.equal(followingOnly.stats.posts, 1, "only ALICE's post");

  const commOnly = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    communityFilter: "c_freenet",
    now: NOW,
  });
  assert.equal(commOnly.stats.posts, 1);
  assert.equal(commOnly.posts[0].id, "p1");

  const searched = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    searchQuery: "sunset",
    focusAuthor: ALICE,
    now: NOW,
  });
  assert.equal(searched.posts.find((p) => p.id === "p2")?.matched, true);
  assert.equal(searched.posts.find((p) => p.id === "p1")?.matched, false);
  assert.ok(searched.sapLinks.length >= 2, "focusAuthor traces sap to ALICE's post and comment");
});

test("treeGraph: renderTreeSvg emits finite coordinates, escapes HTML, and respects view modes", () => {
  const selection = { type: "post" as const, postId: "p1", author: ALICE };
  const model = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    selection,
    now: NOW,
  });

  for (const mode of ["full", "canopy", "roots"] as const) {
    const svg = renderTreeSvg(model, { mode, selection, zoom: 1.5, panX: 12, panY: -8 });
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
    assert.ok(!svg.includes("<script>"), "untrusted script tag escaped");
    assert.ok(!svg.includes("<b>Bold reply</b>"), "reply HTML escaped");
    if (mode === "canopy") assert.doesNotMatch(svg, /class="tree-roots-layer"/);
    if (mode === "roots") assert.doesNotMatch(svg, /class="tree-crown-layer"/);
    if (mode === "full") assert.match(svg, /tree-sap-filament/);
  }
});

test("treeGraph: renderTreeInspectorHtml renders overview and node details safely", () => {
  const model = buildTreeGraph({
    posts: POSTS,
    communities: [COMM],
    peers: PEERS,
    myPubkey: ME,
    myName: "You",
    now: NOW,
  });
  const getName = (pk: string) => PEERS.find((p) => p.pubkey === pk)?.name ?? pk.slice(0, 6);

  const overview = renderTreeInspectorHtml(model, null, POSTS, [COMM], getName);
  assert.match(overview, /Network Organism/);
  assert.match(overview, /data-tree-open-milestones/);

  const postInsp = renderTreeInspectorHtml(model, { type: "post", postId: "p1", author: ALICE }, POSTS, [COMM], getName);
  assert.match(postInsp, /data-tree-open-post="p1"/);
  assert.match(postInsp, /Launching Living Tree on Radica/);

  const rootInsp = renderTreeInspectorHtml(model, { type: "root", pubkey: STRANGER }, POSTS, [COMM], getName);
  assert.ok(!rootInsp.includes("<script>"));
  assert.match(rootInsp, /linfa-plant/);
});

test("treeGraph: an article hangs on the Articles bough, not on the bough of its category", () => {
  const article = makePost({ id: "art1", author: ALICE, caption: `📰 Spore beta\nradica-article:${"ab".repeat(32)}` });
  const model = buildTreeGraph({ posts: [article, makePost({ id: "t1", author: BOB })], communities: [], peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  const bough = model.boughs.find((b) => b.id === "bough:article");
  assert.equal(bough?.postCount, 1);
  const onBough = model.posts.filter((p) => p.boughId === bough!.id).map((p) => p.id);
  assert.deepEqual(onBough, ["art1"]);
});

test("treeGraph: a post sharing a FreeTunes release hangs on the Music bough", () => {
  const song = makePost({
    id: "ft1",
    author: ALICE,
    caption: `new track http://127.0.0.1:7509/v1/contract/web/HiAQ4ucHkDKw6ShMa9ipX73h9XxdyGD5cN2DSW78Mqev/#/r/5jQAw8QEzaWvC1ZZKnjQwgv7dtCZ9X8vHjTheCRBBygN.${"ab".repeat(48)}`,
  });
  const model = buildTreeGraph({ posts: [song, makePost({ id: "t1", author: BOB })], communities: [], peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  const bough = model.boughs.find((b) => b.id === "bough:music");
  assert.equal(bough?.label, "Music");
  assert.deepEqual(model.posts.filter((p) => p.boughId === bough!.id).map((p) => p.id), ["ft1"]);
});

test("treeGraph: FreeTunes releases nobody posted hang on the Music bough, as releases, without a root", () => {
  const id = "5jQAw8QEzaWvC1ZZKnjQwgv7dtCZ9X8vHjTheCRBBygN";
  const other = "7kRBx9RFzbXwD2aaLokRxhw8euDZ9Y9wJkUifDSCCzhP";
  const artist = "ee".repeat(32);
  const releases = [
    { id, params: "ab".repeat(48), owner: artist, title: "Agravame", artist: "Zima Blue", ts: 1_700_000_000 },
    { id: other, params: "cd".repeat(48), owner: artist, title: "Already shared", artist: "Zima Blue", ts: 1_700_000_100 },
  ];
  const shared = makePost({ id: "s1", author: ALICE, caption: `#/r/${other}.${"cd".repeat(48)}` });
  const extra = releaseTreePosts(releases, [shared]);
  assert.deepEqual(extra.map((p) => p.id), [`ft:${id}`], "a release a post already shares is not added twice");
  assert.equal(extra[0].timestamp, 1_700_000_000_000, "directory seconds become ms");

  const model = buildTreeGraph({ posts: [shared, ...extra], communities: [], peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  const bough = model.boughs.find((b) => b.id === "bough:music");
  assert.deepEqual(model.posts.filter((p) => p.boughId === bough!.id).map((p) => p.id).sort(), [`ft:${id}`, "s1"]);
  assert.ok(!model.roots.some((r) => r.pubkey === artist), "the artist is no Radica persona: no root");

  const insp = renderTreeInspectorHtml(model, { type: "post", postId: `ft:${id}`, author: artist }, [shared, ...extra], [], (pk) => pk.slice(0, 6));
  assert.match(insp, /FreeTunes Release/);
  assert.match(insp, /Agravame — Zima Blue/);
  assert.doesNotMatch(insp, /data-tree-open-profile/);
});

test("treeGraph: an old article stays on the tree even when 48+ newer posts fill it", () => {
  const article = makePost({ id: "art-old", author: ALICE, timestamp: NOW - 30 * 86_400_000, caption: `📰 Old essay\nradica-article:${"cd".repeat(32)}` });
  const busy = Array.from({ length: 60 }, (_, i) => makePost({ id: `n${i}`, author: BOB, timestamp: NOW - i * 60_000 }));
  const model = buildTreeGraph({ posts: [article, ...busy], communities: [], peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  assert.ok(model.posts.some((p) => p.id === "art-old"));
  assert.equal(model.posts.length, 48);
});

test("treeGraph: posts on a crowded bough keep a minimum distance and their leaves follow the branch", () => {
  const many = Array.from({ length: 40 }, (_, i) =>
    makePost({
      id: `t${i}`,
      author: ALICE,
      timestamp: NOW - i * HOUR,
      comments: { [`${BOB}:c${i}`]: { id: `c${i}`, post_id: `t${i}`, author: BOB, text: "nice", timestamp: NOW - i * HOUR + 1, sig: "s" } },
    })
  );
  const model = buildTreeGraph({ posts: many, communities: [], peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  assert.ok(model.posts.length >= 30);
  for (let i = 0; i < model.posts.length; i++)
    for (let j = i + 1; j < model.posts.length; j++) {
      const a = model.posts[i], b = model.posts[j];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius, `${a.id} overlaps ${b.id}`);
    }
  // a single leaf sits at t = 0.62 on the quadratic branch from start through ctrl to end
  for (const p of model.posts) {
    const t = 0.62, u = 1 - t;
    const bx = u * u * p.startX + 2 * u * t * p.ctrlX + t * t * p.x;
    assert.ok(Math.abs(p.leaves[0].branchX - bx) < 0.5, `leaf of ${p.id} left its branch`);
  }
});

function makeCommunity(index: number): Community {
  return {
    id: `c_${index}`,
    name: `Community ${index}`,
    slug: `comm${index}`,
    description: "Test community",
    created_at: NOW - 200 * HOUR,
    creator: ALICE,
    moderators: [ALICE],
    members: [ME, ALICE, BOB],
    deleted_post_ids: [],
    sig: "sig",
  };
}

test("treeGraph: layoutCanopyBoughs centers busiest rank, balances left/right, and gives busy boughs wider clearance", () => {
  assert.deepEqual(layoutCanopyBoughs([]), []);

  const one = layoutCanopyBoughs([10]);
  assert.equal(one.length, 1);
  assert.equal(one[0].rank, 0);
  assert.ok(Math.abs(one[0].angle + Math.PI / 2) < 1e-9);

  const two = layoutCanopyBoughs([12, 4]);
  assert.equal(two.length, 2);
  assert.ok(two[0].angle < two[1].angle, "angles strictly increase left-to-right");
  assert.ok(
    Math.abs(two[0].angle + Math.PI / 2) < Math.abs(two[1].angle + Math.PI / 2),
    "rank 0 sits closer to vertical crown than rank 1"
  );

  for (const counts of [
    [10, 5, 2],
    [15, 8, 6, 3],
    [20, 12, 9, 6, 4, 2, 1],
    [20, 8, 6, 4, 3, 2, 1, 1],
  ]) {
    const slots = layoutCanopyBoughs(counts);
    assert.equal(slots.length, counts.length);
    for (let i = 1; i < slots.length; i++) {
      assert.ok(slots[i - 1].angle < slots[i].angle, `angles strictly increasing for n=${counts.length}`);
    }
    const center = slots.find((s) => s.rank === 0)!;
    assert.ok(Math.abs(center.angle + Math.PI / 2) < 1e-9, `rank 0 centered at -90° for n=${counts.length}`);
  }

  const weighted = layoutCanopyBoughs([20, 8, 6, 4, 3, 2, 1, 1]);
  const centerIdx = weighted.findIndex((s) => s.rank === 0);
  const leftGapToCenter = weighted[centerIdx].angle - weighted[centerIdx - 1].angle;
  const outerLeftGap = weighted[1].angle - weighted[0].angle;
  const rightGapToCenter = weighted[centerIdx + 1].angle - weighted[centerIdx].angle;
  const outerRightGap = weighted[weighted.length - 1].angle - weighted[weighted.length - 2].angle;
  assert.ok(leftGapToCenter > outerLeftGap, "left gap around busiest bough exceeds outer left gap");
  assert.ok(rightGapToCenter > outerRightGap, "right gap around busiest bough exceeds outer right gap");
});

test("treeGraph: buildTreeGraph centers Thoughts with balanced left/right boughs, bounded height, and weighted bough strokes", () => {
  const counts = [8, 6, 4, 3, 2, 1, 1];
  const comms = counts.map((_, i) => makeCommunity(i));
  const posts: Post[] = [];
  let seq = 0;
  for (let t = 0; t < 20; t++) {
    posts.push(makePost({ id: `th_${t}`, author: ALICE, timestamp: NOW - seq++ * 1000 }));
  }
  counts.forEach((n, ci) => {
    for (let k = 0; k < n; k++) {
      posts.push(makePost({ id: `cm_${ci}_${k}`, author: BOB, community_id: comms[ci].id, timestamp: NOW - seq++ * 1000 }));
    }
  });

  const model = buildTreeGraph({ posts, communities: comms, peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  assert.equal(model.boughs.length, 8);

  const thoughts = model.boughs.find((b) => b.id === "bough:thought");
  assert.ok(thoughts, "Thoughts bough present");
  assert.ok(Math.abs(thoughts.x) < 0.5, `Thoughts centered near x=0 (got x=${thoughts.x})`);
  assert.ok(Math.abs(thoughts.angle + Math.PI / 2) < 1e-6, "Thoughts angled straight up at -90°");

  const leftCount = model.boughs.filter((b) => b.x < -0.5).length;
  const rightCount = model.boughs.filter((b) => b.x > 0.5).length;
  assert.ok(leftCount >= 3, `at least 3 boughs on left side (got ${leftCount})`);
  assert.ok(rightCount >= 3, `at least 3 boughs on right side (got ${rightCount})`);

  for (const b of model.boughs) {
    assert.ok(b.y >= -340, `bough ${b.label} y=${b.y} stays within canopy top bounds`);
  }

  const svg = renderTreeSvg(model, { mode: "full" });
  const widths = [...svg.matchAll(/<path class="tree-bough[^"]*" stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.equal(widths.length, model.boughs.length);
  const thoughtsIdx = model.boughs.findIndex((b) => b.id === "bough:thought");
  const smallIdx = model.boughs.findIndex((b) => b.postCount === 1);
  assert.ok(widths[thoughtsIdx] > widths[smallIdx], "busiest bough stroke-width is stouter than 1-post bough");
});

test("treeGraph: 8 equal-weight boughs keep 84x20 label pills separated without overlap", () => {
  const comms = Array.from({ length: 8 }, (_, i) => makeCommunity(i));
  const posts: Post[] = [];
  let seq = 0;
  comms.forEach((c, ci) => {
    for (let k = 0; k < 5; k++) {
      posts.push(makePost({ id: `eq_${ci}_${k}`, author: ALICE, community_id: c.id, timestamp: NOW - seq++ * 1000 }));
    }
  });

  const model = buildTreeGraph({ posts, communities: comms, peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  assert.equal(model.boughs.length, 8);
  for (let i = 0; i < model.boughs.length; i++) {
    for (let j = i + 1; j < model.boughs.length; j++) {
      const a = model.boughs[i];
      const b = model.boughs[j];
      const sep = Math.abs(a.x - b.x) >= 84 || Math.abs(a.y - b.y) >= 20;
      assert.ok(sep, `bough pills ${a.label} (${a.x},${a.y}) and ${b.label} (${b.x},${b.y}) overlap`);
    }
  }
});

test("treeGraph: posts from overflow communities beyond MAX_BOUGHS fall back to the busiest center bough", () => {
  const counts = [12, 3, 3, 3, 3, 3, 3, 3, 1, 1];
  const comms = counts.map((_, i) => makeCommunity(i));
  const posts: Post[] = [];
  let seq = 0;
  counts.forEach((n, ci) => {
    for (let k = 0; k < n; k++) {
      posts.push(makePost({ id: `ov_${ci}_${k}`, author: ALICE, community_id: comms[ci].id, timestamp: NOW - seq++ * 1000 }));
    }
  });

  const model = buildTreeGraph({ posts, communities: comms, peers: PEERS, myPubkey: ME, myName: "You", now: NOW });
  assert.equal(model.boughs.length, 8);
  const dropped1 = model.posts.find((p) => p.id === "ov_8_0");
  const dropped2 = model.posts.find((p) => p.id === "ov_9_0");
  assert.equal(dropped1?.boughId, comms[0].id, "9th community post falls back to busiest bough");
  assert.equal(dropped2?.boughId, comms[0].id, "10th community post falls back to busiest bough");
});

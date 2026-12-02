// Living Tree glue: feeds the lazy treePage.ts chunk its data and opens it from the rail, the feed
// and Milestones. Moved out of main.ts; initLivingTree runs where the block's listeners were.
import { freenet } from "./freenet";
import { linfaOf } from "./linfa.ts";
import { RADICA_MAINTAINER, type Community, type Post, type UserIdentity } from "./types.ts";
import { growRoots } from "./rootsfx.ts";
import type { TreePeerInput } from "./treeGraph.ts";
import { releaseTreePosts, FT_TREE_PREFIX, type FtReleaseItem } from "./freetunes.ts";
import { selectCommunity } from "./communities.ts";
import { guestPreferKeys } from "./guestMode.ts";
import type { WebOfTrust } from "./wot.ts";
import type { Counts } from "./milestones.ts";

/** main.ts state the block reads and writes: live getters/setters, the variables stay in main.ts. */
export interface LivingTreeState {
  readonly currentIdentity: UserIdentity | null;
  readonly timelinePosts: Post[];
  readonly allCommunities: Community[];
  readonly followingKeys: string[];
  readonly supporterKeys: string[];
  readonly ghostkeyKeys: string[];
  treeExplorePosts: Post[] | null;
  treePageModP: Promise<typeof import("./treePage.ts")> | null;
}

/** What the block needs from main.ts. */
export interface LivingTreeDeps {
  state: LivingTreeState;
  closeRailPages(except?: HTMLElement): void;
  getAuthorDisplayName(pubkey: string): string;
  getWebOfTrust(): WebOfTrust;
  hiddenCommunityIds(): Map<string, string>;
  isHiddenAuthor(pubkey: string): boolean;
  networkCounts(posts: Post[]): Counts;
  openUserProfile(pubkey: string): unknown;
  renderMilestones(c: Counts): void;
  showMyPost(postId: string, author?: string): unknown;
  showProfilePage(show: boolean): void;
  withPageLoading<T>(p: Promise<T>): Promise<T>;
  milestonesModal: HTMLElement;
  openMusicBtn: HTMLButtonElement | null;
}

let S: LivingTreeState;
let closeRailPages: LivingTreeDeps["closeRailPages"];
let getAuthorDisplayName: LivingTreeDeps["getAuthorDisplayName"];
let getWebOfTrust: LivingTreeDeps["getWebOfTrust"];
let hiddenCommunityIds: LivingTreeDeps["hiddenCommunityIds"];
let isHiddenAuthor: LivingTreeDeps["isHiddenAuthor"];
let networkCounts: LivingTreeDeps["networkCounts"];
let openUserProfile: LivingTreeDeps["openUserProfile"];
let renderMilestones: LivingTreeDeps["renderMilestones"];
let showMyPost: LivingTreeDeps["showMyPost"];
let showProfilePage: LivingTreeDeps["showProfilePage"];
let withPageLoading: LivingTreeDeps["withPageLoading"];
let milestonesModal: HTMLElement;
let openMusicBtn: HTMLButtonElement | null;

let treeModal: HTMLElement;
/** FreeTunes directory releases, hung on the tree's Music bough (not post authors: they get no root). */
let treeReleases: FtReleaseItem[] = [];

function collectTreePosts(): Post[] {
  const byKey = new Map<string, Post>();
  const add = (p: Post) => {
    if (!p || isHiddenAuthor(p.author)) return;
    byKey.set(`${p.author}:${p.id}`, p);
  };
  for (const p of S.treeExplorePosts ?? []) add(p);
  for (const p of S.timelinePosts) add(p);
  for (const p of Object.values(freenet.peerCache || {})) add(p);
  return [...byKey.values()];
}

function collectTreePeers(posts: Post[]): TreePeerInput[] {
  const wot = getWebOfTrust();
  const me = S.currentIdentity?.pubkey ?? "";
  const now = Date.now();
  const postCountBy = new Map<string, number>();
  const commentCountBy = new Map<string, number>();
  const firstSeenBy = new Map<string, number>();
  const lastActiveBy = new Map<string, number>();

  const noteActivity = (pk: string, ts: number) => {
    if (!pk || !ts) return;
    firstSeenBy.set(pk, Math.min(firstSeenBy.get(pk) ?? Infinity, ts));
    lastActiveBy.set(pk, Math.max(lastActiveBy.get(pk) ?? 0, ts));
  };

  for (const p of posts) {
    postCountBy.set(p.author, (postCountBy.get(p.author) ?? 0) + 1);
    noteActivity(p.author, p.timestamp);
    for (const c of Object.values(p.comments ?? {})) {
      if (!c || c.text === "") continue;
      commentCountBy.set(c.author, (commentCountBy.get(c.author) ?? 0) + 1);
      noteActivity(c.author, c.timestamp);
    }
  }

  const allKeys = new Set<string>([
    ...(me ? [me] : []),
    ...S.followingKeys,
    ...Object.keys(freenet.knownPeers || {}),
    ...postCountBy.keys(),
    ...commentCountBy.keys(),
  ]);

  const supporterSet = new Set([...S.supporterKeys, ...S.ghostkeyKeys]);
  const trustFn = (pk: string) => wot.trustTier(pk);

  return [...allKeys]
    .filter((pk) => pk && !isHiddenAuthor(pk))
    .map((pk) => {
      const postsCnt = postCountBy.get(pk) ?? 0;
      const commentsCnt = commentCountBy.get(pk) ?? 0;
      const lastActive = lastActiveBy.get(pk) ?? 0;
      const joinedAt = firstSeenBy.get(pk) ?? 0;
      const linfaTotal = postsCnt > 0 || commentsCnt > 0 ? linfaOf(posts, pk, trustFn, now).total : 0;
      return {
        pubkey: pk,
        name: getAuthorDisplayName(pk),
        trustTier: wot.trustTier(pk),
        postCount: postsCnt,
        commentCount: commentsCnt,
        linfaTotal,
        fresh: lastActive > 0 && now - lastActive <= 24 * 60 * 60 * 1000,
        joinedAt: Number.isFinite(joinedAt) ? joinedAt : 0,
        supporter: supporterSet.has(pk),
      };
    });
}

function loadTreePage() {
  if (!S.treePageModP) {
    S.treePageModP = withPageLoading(import("./treePage.ts")).then((m) => {
      m.initTreePage({
        getPosts: () => {
          const posts = collectTreePosts();
          return [...posts, ...releaseTreePosts(treeReleases.filter((r) => !isHiddenAuthor(r.owner)), posts)];
        },
        getCommunities: () => {
          const hidden = hiddenCommunityIds();
          return S.allCommunities.filter((c) => !hidden.has(c.id));
        },
        getPeers: () => collectTreePeers(collectTreePosts()),
        getMyPubkey: () => S.currentIdentity?.pubkey ?? "",
        getMyName: () => (S.currentIdentity ? getAuthorDisplayName(S.currentIdentity.pubkey) : "You"),
        getDisplayName: getAuthorDisplayName,
        refreshNetwork: async () => {
          treeReleases = await freenet.freetunesDirectory();
          S.treeExplorePosts = await freenet.getExploreTimeline(S.currentIdentity, {
            prefer: S.currentIdentity
              ? [...new Set([...getWebOfTrust().tier2, ...S.supporterKeys, ...S.ghostkeyKeys])]
              : guestPreferKeys(RADICA_MAINTAINER, S.supporterKeys, S.ghostkeyKeys),
            skip: isHiddenAuthor,
          });
        },
        onOpenPost: (postId, author) => {
          if (postId.startsWith(FT_TREE_PREFIX)) return openMusicBtn?.click(); // a FreeTunes release: play it in Music
          closeRailPages();
          void showMyPost(postId, author);
        },
        onOpenProfile: (pubkey) => {
          void openUserProfile(pubkey);
        },
        onOpenCommunity: (commId) => {
          const comm = S.allCommunities.find((c) => c.id === commId) ?? null;
          closeRailPages();
          showProfilePage(false);
          selectCommunity(comm);
        },
        onOpenMilestones: async () => {
          renderMilestones(networkCounts(await freenet.getExploreTimeline(S.currentIdentity)));
          milestonesModal.style.display = "flex";
          growRoots();
        },
      });
      return m;
    });
  }
  return S.treePageModP;
}

export function initLivingTree(deps: LivingTreeDeps) {
  S = deps.state;
  ({
    closeRailPages, getAuthorDisplayName, getWebOfTrust, hiddenCommunityIds, isHiddenAuthor, networkCounts, openUserProfile,
    renderMilestones, showMyPost, showProfilePage, withPageLoading, milestonesModal, openMusicBtn,
  } = deps);

  treeModal = document.getElementById("tree-modal") as HTMLElement;
  document.getElementById("open-tree-btn")?.addEventListener("click", () => {
    closeRailPages(treeModal);
    void loadTreePage().then((m) => m.openTreePage());
  });
  document.getElementById("tree-close-btn")?.addEventListener("click", () => {
    if (treeModal) treeModal.style.display = "none";
  });
  document.getElementById("feed-open-tree-btn")?.addEventListener("click", () => {
    closeRailPages(treeModal);
    void loadTreePage().then((m) => m.openTreePage());
  });
  document.getElementById("milestones-open-tree-btn")?.addEventListener("click", () => {
    milestonesModal.style.display = "none";
    closeRailPages(treeModal);
    void loadTreePage().then((m) => m.openTreePage());
  });
}

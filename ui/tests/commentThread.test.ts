import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderComment } from "../src/caption.ts";
import {
  MAX_THREAD_DEPTH,
  buildCommentTree,
  flattenCommentTree,
  parseCommentReply,
  withCommentReply,
} from "../src/commentThread.ts";
import type { Comment } from "../src/types.ts";

const authorA = "a".repeat(64);
const authorB = "b".repeat(64);
const authorC = "c".repeat(64);

function makeComment(id: string, author: string, timestamp: number, text: string): Comment {
  return { id, post_id: "post-1", author, text, timestamp, sig: "sig" };
}

describe("parseCommentReply / withCommentReply", () => {
  it("round-trips parent linkage cleanly", () => {
    const parentKey = `${authorA}:c1`;
    const encoded = withCommentReply("Great point!", parentKey);
    assert.equal(encoded, `Great point!\nradica-reply:${parentKey}`);
    assert.deepEqual(parseCommentReply(encoded), { text: "Great point!", replyTo: parentKey });
  });

  it("ignores invalid parent keys and is idempotent when replacing", () => {
    const firstKey = `${authorA}:c1`;
    const secondKey = `${authorB}:c2`;
    const once = withCommentReply("Hello", firstKey);
    const replaced = withCommentReply(once, secondKey);
    assert.deepEqual(parseCommentReply(replaced), { text: "Hello", replyTo: secondKey });
    assert.equal(withCommentReply(once, "not-a-valid-key"), "Hello");
    assert.equal(withCommentReply(once, null), "Hello");
  });

  it("renderComment strips radica-reply metadata cleanly", () => {
    const parentKey = `${authorA}:c1`;
    const html = renderComment(withCommentReply("Nice **thread**", parentKey));
    assert.ok(html.includes("Nice"));
    assert.ok(!html.includes("radica-reply"));
    assert.ok(!html.includes(parentKey));
  });
});

describe("buildCommentTree / flattenCommentTree", () => {
  it("nests replies chronologically under their parent and caps visual depth at MAX_THREAD_DEPTH", () => {
    const root1 = makeComment("c1", authorA, 100, "Root one");
    const root2 = makeComment("c2", authorB, 110, "Root two");
    const r1 = makeComment("c3", authorB, 120, withCommentReply("Depth 1", `${authorA}:c1`));
    const r2 = makeComment("c4", authorC, 130, withCommentReply("Depth 2", `${authorB}:c3`));
    const r3 = makeComment("c5", authorA, 140, withCommentReply("Depth 3", `${authorC}:c4`));
    const r4 = makeComment("c6", authorB, 150, withCommentReply("Depth 4 clamped", `${authorA}:c5`));

    // Deliberately pass out of order
    const roots = buildCommentTree([r4, root2, r2, root1, r3, r1]);
    assert.equal(roots.length, 2);
    assert.equal(roots[0].key, `${authorA}:c1`);
    assert.equal(roots[0].descendantCount, 4);
    assert.equal(roots[1].key, `${authorB}:c2`);

    const flat = flattenCommentTree(roots);
    assert.deepEqual(
      flat.map((x) => [x.node.comment.id, x.node.depth]),
      [
        ["c1", 0],
        ["c3", 1],
        ["c4", 2],
        ["c5", 3],
        ["c6", MAX_THREAD_DEPTH],
        ["c2", 0],
      ],
    );
  });

  it("promotes orphaned replies (e.g. parent missing or moderated) to roots cleanly", () => {
    const missingParent = `${authorC}:deleted`;
    const orphan = makeComment("c2", authorB, 200, withCommentReply("Reply to hidden comment", missingParent));
    const roots = buildCommentTree([orphan]);
    assert.equal(roots.length, 1);
    assert.equal(roots[0].depth, 0);
    assert.equal(roots[0].orphanedParent, true);
    assert.equal(roots[0].body, "Reply to hidden comment");
  });

  it("breaks cycles safely without looping forever", () => {
    const a = makeComment("a1", authorA, 100, withCommentReply("A", `${authorB}:b1`));
    const b = makeComment("b1", authorB, 200, withCommentReply("B", `${authorA}:a1`));
    const flat = flattenCommentTree(buildCommentTree([a, b]));
    assert.equal(flat.length, 2);
  });

  it("collapses and expands branches accurately", () => {
    const root = makeComment("c1", authorA, 100, "Root");
    const child = makeComment("c2", authorB, 110, withCommentReply("Child", `${authorA}:c1`));
    const grand = makeComment("c3", authorC, 120, withCommentReply("Grandchild", `${authorB}:c2`));

    const roots = buildCommentTree([root, child, grand]);
    const collapsed = flattenCommentTree(roots, new Set([`${authorA}:c1`]));
    assert.equal(collapsed.length, 1);
    assert.equal(collapsed[0].collapsed, true);
    assert.equal(collapsed[0].hiddenReplies, 2);
  });
});

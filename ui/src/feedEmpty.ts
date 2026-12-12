// What the empty feed says (TASK-091). Pure: no DOM, so tests import it without a node.

/** First match wins: posts hidden by a filter, then no node, then a filter over nothing, then a feed with no posts. */
export function feedEmptyText(o: { online: boolean; hasPosts: boolean; hasFilter: boolean }): { title: string; hint: string } {
  if (o.hasFilter && (o.hasPosts || o.online)) {
    return { title: "No posts match your search or filter.", hint: "Try other words, or clear the filter." };
  }
  if (!o.online) {
    return {
      title: "Not connected to a Freenet node.",
      hint: "Only posts stored on this device can show here. Start your node, then reload the page.",
    };
  }
  return { title: "No posts here yet.", hint: "New posts appear as your node receives them. You can also publish the first one." };
}

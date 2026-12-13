import { test as base } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

/**
 * `test` for a page on its own. Every WebSocket but the dev server's is refused: "Create New Keypair" must never reach a
 * real node on this machine. The dev server also relays posts between open pages (vite.config.ts): those are dropped,
 * or a post from the test running in the other worker would redraw this one's page.
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.routeWebSocket(/.*/, (ws) => {
      if (new URL(ws.url()).host !== "localhost:5199") return void ws.close();
      const server = ws.connectToServer();
      server.onMessage((m) => {
        if (!/"event":"(radica|spruce):/.test(String(m))) ws.send(m);
      });
    });
    await use(context);
  },
});

// Radica <-> Telegram bridge (tasks/071-telegram-bridge.md): the Matrix bridge loop with a Telegram client. Run: `node src/main.js`.
import { run, log } from "../../bridge-matrix/src/main.js";
import { loadTelegramConfig, createTelegramClient, TELEGRAM_NET } from "./telegram.js";

const config = loadTelegramConfig(process.env);
await run({ config, client: createTelegramClient({ token: config.botToken, log }), net: TELEGRAM_NET });

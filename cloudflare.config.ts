import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "tg-inline-media-tagger",
		compatibilityDate: "2026-12-07",
		entrypoint,
		observability: { enabled: true },
		env: {
			DB: bindings.d1({ id: "c123d4bf-655a-4e62-b826-647165eb453c", name: "tg-media-tagger" }),
			BOT_TOKEN: bindings.secret(),
			WEBHOOK_SECRET: bindings.secret(),
			// Telegram user id of the only person the bot serves.
			OWNER_ID: bindings.text("6876708840"),
			BOT_USERNAME: bindings.text("PouriVaultBot"),
			// Private channel that keeps a copy of every saved item.
			CHANNEL_ID: bindings.text("-1005896755555"),
		},
	},
});

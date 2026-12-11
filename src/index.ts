import { env } from "cloudflare:workers";
import { Bot } from "./bot.ts";
import { type TgUpdate, telegramApi } from "./telegram.ts";

const COMMANDS = [
	{ command: "list", description: "Newest items, optionally filtered by tag" },
	{ command: "listgifs", description: "GIFs, optionally filtered by tag" },
	{ command: "liststickers", description: "Stickers, optionally filtered by tag" },
	{ command: "listvideos", description: "Videos, optionally filtered by tag" },
	{ command: "untagged", description: "Items with no tags" },
	{ command: "tags", description: "All tags with counts" },
	{ command: "count", description: "How many items you have" },
	{ command: "cancel", description: "Stop tagging the last item" },
	{ command: "help", description: "How to use the bot" },
];

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

function makeBot() {
	return new Bot(
		env.DB,
		telegramApi(env.BOT_TOKEN),
		{ ownerId: Number(env.OWNER_ID), channelId: env.CHANNEL_ID ?? "" },
		env.BOT_USERNAME,
	);
}

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "POST" && url.pathname === "/webhook") {
			const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
			if (!timingSafeEqual(secret, env.WEBHOOK_SECRET)) {
				return new Response("forbidden", { status: 403 });
			}
			const update = (await request.json()) as TgUpdate;
			try {
				await makeBot().handle(update);
			} catch (err) {
				// Answer 200 anyway so Telegram does not keep redelivering a
				// broken update; the error lands in Workers Logs.
				console.error("update failed", update.update_id, err);
			}
			return new Response("ok");
		}

		// Points the bot's webhook at this Worker and registers its commands.
		// Protected by the same secret as the webhook.
		if (request.method === "POST" && url.pathname === "/setup") {
			const key = request.headers.get("x-setup-key") ?? "";
			if (!timingSafeEqual(key, env.WEBHOOK_SECRET)) {
				return new Response("forbidden", { status: 403 });
			}
			const api = telegramApi(env.BOT_TOKEN);
			const result = {
				webhook: await api.call("setWebhook", {
					url: `${url.origin}/webhook`,
					secret_token: env.WEBHOOK_SECRET,
					allowed_updates: ["message", "inline_query"],
					drop_pending_updates: true,
				}),
				commands: await api.call("setMyCommands", { commands: COMMANDS }),
				info: await api.call("getWebhookInfo", {}),
			};
			return Response.json(result);
		}

		if (url.pathname === "/") return new Response("tg inline media tagger is running");
		return new Response("not found", { status: 404 });
	},
} satisfies ExportedHandler;

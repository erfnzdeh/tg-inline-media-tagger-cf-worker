import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import schema from "../migrations/0001_init.sql?raw";
import { applyTagEdit, Bot, MAX_TAG_LEN, MAX_TAGS, parseQuery, parseTags } from "../src/bot.ts";
import type { TgApi, TgMessage } from "../src/telegram.ts";

const OWNER = 111;
const STRANGER = 222;
const CHANNEL = "-100123";

interface Call {
	method: string;
	params: Record<string, any>;
}

function fakeApi() {
	const calls: Call[] = [];
	let nextId = 1000;
	const api: TgApi = {
		async call<T>(method: string, params: Record<string, unknown>) {
			calls.push({ method, params: params as Record<string, any> });
			return { message_id: nextId++ } as T;
		},
	};
	return { api, calls };
}

let msgId = 1;
function msg(from: number, fields: Partial<TgMessage>): TgMessage {
	return { message_id: msgId++, chat: { id: from, type: "private" }, from: { id: from }, ...fields };
}
const sticker = (u: string) => ({ sticker: { file_id: `fid-${u}`, file_unique_id: u } });
const gif = (u: string) => ({ animation: { file_id: `fid-${u}`, file_unique_id: u } });
const video = (u: string) => ({ video: { file_id: `fid-${u}`, file_unique_id: u } });
const videoNote = (u: string) => ({ video_note: { file_id: `fid-${u}`, file_unique_id: u } });

async function resetDb() {
	for (const t of ["tags", "pending", "items", "sqlite_sequence"]) {
		await env.DB.prepare(`DROP TABLE IF EXISTS ${t}`).run().catch(() => {});
	}
	const statements = schema
		.replace(/--.*$/gm, "")
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean);
	await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
}

describe("tag parsing", () => {
	it("normalizes, strips # and dedupes", () => {
		expect(parseTags("  Funny #Cat funny,dog ")).toEqual(["funny", "cat", "dog"]);
	});
	it("keeps Persian words", () => {
		expect(parseTags("خنده #گربه")).toEqual(["خنده", "گربه"]);
	});
	it("replaces tags on plain text", () => {
		expect(applyTagEdit(["a", "b"], "c d")).toEqual(["c", "d"]);
	});
	it("adds and removes with + and -", () => {
		expect(applyTagEdit(["a", "b"], "+c -a +b")).toEqual(["b", "c"]);
	});
	it("allows 40 tags of up to 128 characters", () => {
		expect([MAX_TAGS, MAX_TAG_LEN]).toEqual([40, 128]);
		const many = Array.from({ length: 50 }, (_, i) => `t${i}`).join(" ");
		expect(applyTagEdit([], many)).toHaveLength(40);
		expect(parseTags("x".repeat(200))[0]).toHaveLength(128);
	});
	it("reads a kind filter from inline queries", () => {
		expect(parseQuery("gif: fun")).toEqual({ kind: "gif", prefixes: ["fun"] });
		expect(parseQuery("cat")).toEqual({ kind: undefined, prefixes: ["cat"] });
	});
});

describe("bot", () => {
	let bot: Bot;
	let calls: Call[];

	beforeEach(async () => {
		await resetDb();
		const f = fakeApi();
		calls = f.calls;
		bot = new Bot(env.DB, f.api, { ownerId: OWNER, channelId: CHANNEL }, "TestBot");
	});

	const send = (m: TgMessage) => bot.handle({ update_id: 1, message: m });
	const inline = (query: string, from = OWNER, offset = "") =>
		bot.handle({ update_id: 1, inline_query: { id: "q", from: { id: from }, query, offset } });
	const last = (method: string) => calls.filter((c) => c.method === method).at(-1)!;

	it("saves media, copies it to the channel, then tags it", async () => {
		await send(msg(OWNER, sticker("s1")));
		const copy = last("copyMessage");
		expect(copy.params).toMatchObject({ chat_id: CHANNEL, from_chat_id: OWNER });
		expect(last("sendMessage").params.text).toContain("Saved sticker as item 1");

		await send(msg(OWNER, { text: "Funny cat" }));
		expect(last("sendMessage").params.text).toContain("#funny #cat");
		const channelPost = calls.find((c) => c.method === "sendMessage" && c.params.chat_id === CHANNEL)!;
		expect(channelPost.params.text).toContain("#funny #cat");
		expect(channelPost.params.reply_parameters.message_id).toBe(1000);

		const row = await env.DB.prepare("SELECT * FROM items WHERE id = 1").first<any>();
		expect(row).toMatchObject({ kind: "sticker", file_id: "fid-s1", channel_msg_id: 1000 });
	});

	it("keeps tags in the order they were typed", async () => {
		await send(msg(OWNER, { ...video("v1"), caption: "zebra trailer apple" }));
		await inline("");
		expect(last("answerInlineQuery").params.results[0].title).toBe("zebra trailer apple");
		await send(msg(OWNER, { text: "/list" }));
		expect(last("sendMessage").params.text).toContain("#zebra #trailer #apple");
	});

	it("uses a caption as tags", async () => {
		await send(msg(OWNER, { ...gif("g1"), caption: "dance party" }));
		expect(last("sendMessage").params.text).toContain("#dance #party");
	});

	it("answers inline queries by tag prefix, ANDing words", async () => {
		await send(msg(OWNER, { ...sticker("s1"), caption: "funny cat" }));
		await send(msg(OWNER, { ...gif("g1"), caption: "funny dog" }));
		await send(msg(OWNER, { ...video("v1"), caption: "sad" }));

		await inline("fun");
		let ans = last("answerInlineQuery").params;
		expect(ans.is_personal).toBe(true);
		expect(ans.results.map((r: any) => r.id)).toEqual(["2", "1"]);
		expect(ans.results[0]).toEqual({ type: "mpeg4_gif", id: "2", mpeg4_file_id: "fid-g1" });
		expect(ans.results[1]).toEqual({ type: "sticker", id: "1", sticker_file_id: "fid-s1" });

		await inline("fun ca");
		expect(last("answerInlineQuery").params.results.map((r: any) => r.id)).toEqual(["1"]);

		await inline("sticker: funny");
		expect(last("answerInlineQuery").params.results.map((r: any) => r.id)).toEqual(["1"]);

		await inline("");
		ans = last("answerInlineQuery").params;
		expect(ans.results).toHaveLength(3);
		expect(ans.results[0]).toMatchObject({ type: "video", video_file_id: "fid-v1", title: "sad" });

		await inline("nomatch");
		ans = last("answerInlineQuery").params;
		expect(ans.results).toEqual([]);
		expect(ans.button.start_parameter).toBe("add");
	});

	it("pages inline results 50 at a time", async () => {
		for (let i = 0; i < 60; i++) await send(msg(OWNER, { ...sticker(`p${i}`), caption: "bulk" }));
		await inline("bulk");
		let ans = last("answerInlineQuery").params;
		expect(ans.results).toHaveLength(50);
		expect(ans.next_offset).toBe("50");
		await inline("bulk", OWNER, "50");
		ans = last("answerInlineQuery").params;
		expect(ans.results).toHaveLength(10);
		expect(ans.next_offset).toBe("");
	});

	it("recognises a duplicate and edits its tags with + and -", async () => {
		await send(msg(OWNER, { ...sticker("s1"), caption: "a b" }));
		const copies = calls.filter((c) => c.method === "copyMessage").length;
		await send(msg(OWNER, sticker("s1")));
		expect(calls.filter((c) => c.method === "copyMessage").length).toBe(copies);
		expect(last("sendMessage").params.text).toContain("Already saved as item 1");
		await send(msg(OWNER, { text: "+c -a" }));
		expect(last("sendMessage").params.text).toContain("#b #c");
		// The channel tag post is edited, not reposted.
		expect(last("editMessageText").params.text).toContain("#b #c");
	});

	it("tags media when replying to it", async () => {
		const original = msg(OWNER, sticker("s1"));
		await send(original);
		await send(msg(OWNER, video("v1")));
		await send(msg(OWNER, { text: "replied", reply_to_message: original }));
		const tags = await env.DB.prepare("SELECT tag FROM tags WHERE item_id = 1").all();
		expect(tags.results).toEqual([{ tag: "replied" }]);
	});

	it("lists, counts, gets, edits and deletes", async () => {
		await send(msg(OWNER, { ...sticker("s1"), caption: "one" }));
		await send(msg(OWNER, { ...gif("g1"), caption: "two" }));
		await send(msg(OWNER, video("v1")));

		await send(msg(OWNER, { text: "/count" }));
		expect(last("sendMessage").params.text).toContain("3 items");
		expect(last("sendMessage").params.text).toContain("Untagged: 1");

		await send(msg(OWNER, { text: "/listgifs" }));
		expect(last("sendMessage").params.text).toContain("/get_2");
		expect(last("sendMessage").params.text).not.toContain("/get_1");

		await send(msg(OWNER, { text: "/untagged" }));
		expect(last("sendMessage").params.text).toContain("/edit_3");

		await send(msg(OWNER, { text: "/get_2" }));
		expect(last("sendAnimation").params).toMatchObject({ animation: "fid-g1", chat_id: OWNER });

		await send(msg(OWNER, { text: "/edit_1" }));
		await send(msg(OWNER, { text: "uno" }));
		expect(last("sendMessage").params.text).toContain("Item 1 (sticker): #uno");

		await send(msg(OWNER, { text: "/tags" }));
		expect(last("sendMessage").params.text).toContain("#uno (1)");

		await send(msg(OWNER, { text: "/delete_1" }));
		expect(last("deleteMessages").params.chat_id).toBe(CHANNEL);
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM items").first("n")).toBe(2);
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM tags WHERE item_id = 1").first("n")).toBe(0);
	});

	it("saves, finds and sends back video messages", async () => {
		await send(msg(OWNER, { ...video("v1"), caption: "ebi" }));
		await send(msg(OWNER, videoNote("n1")));
		expect(last("copyMessage").params.chat_id).toBe(CHANNEL);
		expect(last("sendMessage").params.text).toContain("Saved video message as item 2");
		await send(msg(OWNER, { text: "ابی Ebi" }));
		expect(last("sendMessage").params.text).toContain("Item 2 (video message): #ابی #ebi");

		await inline("round: ebi");
		expect(last("answerInlineQuery").params.results).toEqual([
			{ type: "video", id: "2", video_file_id: "fid-n1", title: "ابی ebi", description: "ابی ebi" },
		]);

		await send(msg(OWNER, { text: "/listrounds" }));
		expect(last("sendMessage").params.text).toContain("/get_2");
		expect(last("sendMessage").params.text).not.toContain("/get_1");

		await send(msg(OWNER, { text: "/get_2" }));
		// Video messages can't carry a caption, so the tags follow separately.
		expect(last("sendVideoNote").params).toEqual({ chat_id: OWNER, video_note: "fid-n1" });
		expect(last("sendMessage").params.text).toContain("/edit_2");
	});

	it("does not put tags on the previous item after unsupported media", async () => {
		await send(msg(OWNER, { ...sticker("s1"), caption: "keep" }));
		await send(msg(OWNER, {}));
		expect(last("sendMessage").params.text).toContain("I can save");
		await send(msg(OWNER, { text: "other tags" }));
		expect(last("sendMessage").params.text).toContain("Send me some media first");
		const tags = await env.DB.prepare("SELECT tag FROM tags WHERE item_id = 1").all();
		expect(tags.results).toEqual([{ tag: "keep" }]);
	});

	it("ignores strangers", async () => {
		await send(msg(STRANGER, sticker("x")));
		expect(last("sendMessage").params.text).toBe("This is a private bot.");
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM items").first("n")).toBe(0);
		await inline("", STRANGER);
		expect(last("answerInlineQuery").params.results).toEqual([]);
	});
});

describe("worker", () => {
	it("rejects webhook calls without the secret", async () => {
		const res = await exports.default.fetch("https://x/webhook", { method: "POST", body: "{}" });
		expect(res.status).toBe(403);
	});
	it("answers the health check", async () => {
		const res = await exports.default.fetch("https://x/");
		expect(res.status).toBe(200);
	});
});

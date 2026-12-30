import { KINDS, type Item, type ItemWithTags, type Kind, Store } from "./db.ts";
import type { TgApi, TgFile, TgInlineQuery, TgMessage, TgUpdate } from "./telegram.ts";

export interface BotConfig {
	ownerId: number;
	/** Private channel that keeps a copy of every item. Empty to skip. */
	channelId: string;
}

export const MAX_TAGS = 40;
export const MAX_TAG_LEN = 128;
const INLINE_PAGE = 50;
const LIST_LIMIT = 40;

const KIND_ICON: Record<Kind, string> = {
	sticker: "🏷",
	gif: "🎞",
	video: "🎬",
	photo: "🖼",
	voice: "🎙",
	video_note: "⏺",
};

const KIND_LABEL: Record<Kind, string> = {
	sticker: "sticker",
	gif: "gif",
	video: "video",
	photo: "photo",
	voice: "voice",
	video_note: "video message",
};

const KIND_ALIASES: Record<string, Kind> = {
	sticker: "sticker",
	stickers: "sticker",
	s: "sticker",
	gif: "gif",
	gifs: "gif",
	g: "gif",
	video: "video",
	videos: "video",
	v: "video",
	photo: "photo",
	photos: "photo",
	p: "photo",
	voice: "voice",
	voices: "voice",
	round: "video_note",
	rounds: "video_note",
	r: "video_note",
};

/** Split free text into normalized tags: lowercase, no leading '#', deduped. */
export function parseTags(text: string): string[] {
	const seen = new Set<string>();
	for (const raw of text.split(/[\s,،]+/u)) {
		const tag = raw.replace(/^#+/u, "").toLowerCase().slice(0, MAX_TAG_LEN);
		if (tag) seen.add(tag);
	}
	return [...seen];
}

/**
 * Work out the new tag list. "a b" replaces the tags; when every word starts
 * with + or -, the words add or remove tags instead.
 */
export function applyTagEdit(current: string[], text: string): string[] {
	const words = text.trim().split(/[\s,،]+/u).filter(Boolean);
	const isEdit = words.length > 0 && words.every((w) => /^[+-]/u.test(w));
	if (!isEdit) return parseTags(text).slice(0, MAX_TAGS);
	const result = [...current];
	for (const w of words) {
		const [tag] = parseTags(w.slice(1));
		if (!tag) continue;
		const i = result.indexOf(tag);
		if (w.startsWith("+") && i < 0) result.push(tag);
		if (w.startsWith("-") && i >= 0) result.splice(i, 1);
	}
	return result.slice(0, MAX_TAGS);
}

/** Pull a kind filter such as "gif:" out of an inline query. */
export function parseQuery(query: string): { kind?: Kind; prefixes: string[] } {
	let kind: Kind | undefined;
	const prefixes: string[] = [];
	for (const tag of parseTags(query)) {
		const m = /^(\p{L}+):$/u.exec(tag);
		const alias = m ? KIND_ALIASES[m[1]!] : undefined;
		if (alias) kind = alias;
		else prefixes.push(tag);
	}
	return { kind, prefixes };
}

export function mediaOf(msg: TgMessage): { kind: Kind; file: TgFile } | null {
	if (msg.sticker) return { kind: "sticker", file: msg.sticker };
	if (msg.animation) return { kind: "gif", file: msg.animation };
	if (msg.video) return { kind: "video", file: msg.video };
	if (msg.voice) return { kind: "voice", file: msg.voice };
	if (msg.video_note) return { kind: "video_note", file: msg.video_note };
	if (msg.photo?.length) return { kind: "photo", file: msg.photo[msg.photo.length - 1]! };
	return null;
}

export function escapeHtml(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function tagLine(tags: string[]): string {
	return tags.length ? tags.map((t) => `#${escapeHtml(t)}`).join(" ") : "<i>no tags</i>";
}

/** Text for the channel post that sits under each saved item. */
function channelText(item: Item, tags: string[]): string {
	return `${KIND_ICON[item.kind]} item ${item.id}\n${tags.length ? tags.map((t) => `#${t}`).join(" ") : "(no tags)"}`;
}

export function inlineResult(item: ItemWithTags): Record<string, unknown> {
	const id = String(item.id);
	const title = item.tags.join(" ") || `item ${item.id}`;
	switch (item.kind) {
		case "sticker":
			return { type: "sticker", id, sticker_file_id: item.file_id };
		case "gif":
			return { type: "mpeg4_gif", id, mpeg4_file_id: item.file_id };
		case "video":
			return { type: "video", id, video_file_id: item.file_id, title, description: title };
		case "video_note":
			// The Bot API has no inline result type for video messages, but one
			// offered as a cached video still arrives as a round video message.
			return { type: "video", id, video_file_id: item.file_id, title, description: title };
		case "photo":
			return { type: "photo", id, photo_file_id: item.file_id };
		case "voice":
			return { type: "voice", id, voice_file_id: item.file_id, title };
	}
}

const SEND_METHOD: Record<Kind, [string, string]> = {
	sticker: ["sendSticker", "sticker"],
	gif: ["sendAnimation", "animation"],
	video: ["sendVideo", "video"],
	photo: ["sendPhoto", "photo"],
	voice: ["sendVoice", "voice"],
	video_note: ["sendVideoNote", "video_note"],
};

/** Kinds Telegram sends without a caption. */
const NO_CAPTION: ReadonlySet<Kind> = new Set<Kind>(["sticker", "video_note"]);

export const HELP = `<b>Your private media tagger</b>

<b>Save:</b> send or forward a sticker, GIF, video, photo, voice message or video message, then send its tags in the next message (space separated). A caption on the media works as tags too.

<b>Change tags:</b> reply to the media with new tags, or use /edit_ID then send tags.
• <code>funny cat</code> replaces the tags
• <code>+cute -cat</code> adds or removes tags

<b>Search anywhere:</b> type <code>@BOT tag</code> in any chat. Several words must all match, and each word matches the start of a tag. Add <code>gif:</code>, <code>sticker:</code>, <code>video:</code>, <code>photo:</code>, <code>voice:</code> or <code>round:</code> (video messages) to limit the type.

<b>Commands</b>
/list [tag]: newest items (also /listgifs, /liststickers, /listvideos, /listphotos, /listvoices, /listrounds)
/untagged: items with no tags
/tags: all tags with counts
/count: how many items you have
/get_ID: send an item back
/edit_ID: tag an item again
/delete_ID: delete an item (or reply /delete to it)
/cancel: stop tagging the last item`;

export class Bot {
	private readonly store: Store;

	constructor(
		db: D1Database,
		private readonly api: TgApi,
		private readonly cfg: BotConfig,
		private readonly botUsername = "BOT",
	) {
		this.store = new Store(db);
	}

	async handle(update: TgUpdate): Promise<void> {
		if (update.message) return this.onMessage(update.message);
		if (update.inline_query) return this.onInline(update.inline_query);
	}

	private reply(msg: TgMessage, text: string, extra: Record<string, unknown> = {}) {
		return this.api.call("sendMessage", {
			chat_id: msg.chat.id,
			text,
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
			reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
			...extra,
		});
	}

	private async onMessage(msg: TgMessage) {
		if (msg.chat.type !== "private" || !msg.from) return;
		if (msg.from.id !== this.cfg.ownerId) {
			await this.reply(msg, "This is a private bot.");
			return;
		}
		const owner = msg.from.id;

		const media = mediaOf(msg);
		if (media) return this.onMedia(msg, owner, media.kind, media.file);

		const text = msg.text?.trim();
		if (!text) {
			// Otherwise the tags meant for this message would land on the last item.
			await this.store.clearPending(owner);
			await this.reply(msg, "I can save stickers, GIFs, videos, photos, voice messages and video messages.");
			return;
		}
		if (text.startsWith("/")) return this.onCommand(msg, owner, text);

		// A text reply to a media message tags that media.
		const replied = msg.reply_to_message && mediaOf(msg.reply_to_message);
		if (replied) {
			const item = await this.store.findByUnique(owner, replied.file.file_unique_id);
			if (!item) {
				await this.reply(msg, "That media is not saved yet. Send it to me first.");
				return;
			}
			return this.tagItem(msg, owner, item, text);
		}

		const pendingId = await this.store.getPending(owner);
		const item = pendingId ? await this.store.get(owner, pendingId) : null;
		if (!item) {
			await this.reply(msg, "Send me some media first, then its tags. /help explains more.");
			return;
		}
		return this.tagItem(msg, owner, item, text);
	}

	private async onMedia(msg: TgMessage, owner: number, kind: Kind, file: TgFile) {
		let item = await this.store.findByUnique(owner, file.file_unique_id);
		const isNew = !item;
		if (item) {
			if (item.file_id !== file.file_id) await this.store.refreshFileId(item.id, file.file_id);
		} else {
			item = await this.store.insert(owner, kind, file.file_id, file.file_unique_id);
			await this.copyToChannel(msg, item);
		}
		await this.store.setPending(owner, item.id);

		const caption = msg.caption?.trim();
		if (caption) return this.tagItem(msg, owner, item, caption);

		const tags = isNew ? [] : await this.store.tagsOf(item.id);
		const head = isNew
			? `Saved ${KIND_LABEL[kind]} as item ${item.id}.`
			: `Already saved as item ${item.id}: ${tagLine(tags)}`;
		const ask = isNew
			? "Now send its tags, separated by spaces."
			: "Send new tags to replace them, or <code>+tag</code> / <code>-tag</code> to add or remove.";
		await this.reply(msg, `${head}\n${ask}`);
	}

	private async tagItem(msg: TgMessage, owner: number, item: Item, text: string) {
		const current = await this.store.tagsOf(item.id);
		const tags = applyTagEdit(current, text);
		if (tags.length === 0 && current.length === 0) {
			await this.reply(msg, "I couldn't find any tags in that. Send words separated by spaces.");
			return;
		}
		await this.store.setTags(item.id, tags);
		await this.store.setPending(owner, item.id);
		await this.syncChannelTags(item, tags);
		await this.reply(
			msg,
			`✅ Item ${item.id} (${KIND_LABEL[item.kind]}): ${tagLine(tags)}\nSearch it with <code>@${this.botUsername} ${escapeHtml(tags[0] ?? "")}</code>`,
		);
	}

	private async copyToChannel(msg: TgMessage, item: Item) {
		if (!this.cfg.channelId) return;
		try {
			const copied = await this.api.call<{ message_id: number }>("copyMessage", {
				chat_id: this.cfg.channelId,
				from_chat_id: msg.chat.id,
				message_id: msg.message_id,
				caption: "",
				disable_notification: true,
			});
			item.channel_msg_id = copied.message_id;
			await this.store.setChannelIds(item.id, { channel_msg_id: copied.message_id });
		} catch (err) {
			console.error("copy to channel failed", item.id, err);
		}
	}

	private async syncChannelTags(item: Item, tags: string[]) {
		if (!this.cfg.channelId || !item.channel_msg_id) return;
		const text = channelText(item, tags);
		try {
			if (item.tag_msg_id) {
				await this.api.call("editMessageText", {
					chat_id: this.cfg.channelId,
					message_id: item.tag_msg_id,
					text,
				});
				return;
			}
			const sent = await this.api.call<{ message_id: number }>("sendMessage", {
				chat_id: this.cfg.channelId,
				text,
				disable_notification: true,
				reply_parameters: { message_id: item.channel_msg_id, allow_sending_without_reply: true },
			});
			item.tag_msg_id = sent.message_id;
			await this.store.setChannelIds(item.id, { tag_msg_id: sent.message_id });
		} catch (err) {
			// "message is not modified" is harmless; anything else is logged.
			if (!String(err).includes("not modified")) console.error("channel tag sync failed", item.id, err);
		}
	}

	private async onCommand(msg: TgMessage, owner: number, text: string) {
		const [head = "", ...rest] = text.split(/\s+/u);
		const arg = rest.join(" ");
		// "/get_12@BotName" -> name "get", id 12
		const m = /^\/([a-z]+)(?:_(\d+))?(?:@\w+)?$/iu.exec(head);
		const name = m?.[1]?.toLowerCase() ?? "";
		const id = m?.[2] ? Number(m[2]) : /^\d+$/u.test(rest[0] ?? "") ? Number(rest[0]) : undefined;

		switch (name) {
			case "start":
			case "help":
				await this.reply(msg, HELP.replaceAll("@BOT", `@${this.botUsername}`));
				return;
			case "count":
				return this.cmdCount(msg, owner);
			case "tags":
				return this.cmdTags(msg, owner);
			case "list":
			case "listgifs":
			case "liststickers":
			case "listvideos":
			case "listphotos":
			case "listvoices":
			case "listrounds": {
				const kind = name === "list" ? undefined : KIND_ALIASES[name.slice(4)];
				return this.cmdList(msg, owner, kind, arg);
			}
			case "untagged":
				return this.cmdUntagged(msg, owner);
			case "get":
				return this.withItem(msg, owner, id, (item) => this.cmdGet(msg, item));
			case "edit":
				return this.withItem(msg, owner, id, async (item) => {
					await this.store.setPending(owner, item.id);
					const tags = await this.store.tagsOf(item.id);
					await this.reply(msg, `Editing item ${item.id}: ${tagLine(tags)}\nSend the new tags.`);
				});
			case "delete":
				return this.cmdDelete(msg, owner, id);
			case "cancel":
				await this.store.clearPending(owner);
				await this.reply(msg, "OK, nothing is waiting for tags now.");
				return;
			default:
				await this.reply(msg, "I don't know that command. /help lists them.");
		}
	}

	private async withItem(
		msg: TgMessage,
		owner: number,
		id: number | undefined,
		fn: (item: Item) => Promise<unknown>,
	) {
		const item = id !== undefined ? await this.store.get(owner, id) : null;
		if (!item) {
			await this.reply(msg, id === undefined ? "Which item? Add its number, like /get_12." : `There is no item ${id}.`);
			return;
		}
		await fn(item);
	}

	private async cmdCount(msg: TgMessage, owner: number) {
		const counts = await this.store.countByKind(owner);
		const total = Object.values(counts).reduce((a, b) => a + b, 0);
		const untagged = await this.store.countUntagged(owner);
		const lines = KINDS.map((k) => `${KIND_ICON[k]} ${KIND_LABEL[k]}: ${counts[k] ?? 0}`);
		await this.reply(msg, `<b>${total} items</b>\n${lines.join("\n")}\nUntagged: ${untagged}`);
	}

	private async cmdTags(msg: TgMessage, owner: number) {
		const tags = await this.store.allTags(owner, 200);
		if (!tags.length) {
			await this.reply(msg, "No tags yet.");
			return;
		}
		const body = tags.map((t) => `#${escapeHtml(t.tag)} (${t.n})`).join("  ");
		await this.reply(msg, `<b>${tags.length} tags</b>\n${body}`.slice(0, 4000));
	}

	private async cmdList(msg: TgMessage, owner: number, kind: Kind | undefined, arg: string) {
		const q = parseQuery(arg);
		const items = await this.store.search(owner, {
			prefixes: q.prefixes,
			kind: kind ?? q.kind,
			limit: LIST_LIMIT + 1,
			offset: 0,
		});
		if (!items.length) {
			await this.reply(msg, "Nothing found.");
			return;
		}
		const more = items.length > LIST_LIMIT;
		const lines = items
			.slice(0, LIST_LIMIT)
			.map((i) => `${KIND_ICON[i.kind]} /get_${i.id} ${tagLine(i.tags)}`);
		if (more) lines.push(`…showing the newest ${LIST_LIMIT}. Add a tag to narrow it down.`);
		await this.reply(msg, lines.join("\n"));
	}

	private async cmdUntagged(msg: TgMessage, owner: number) {
		const items = (await this.store.search(owner, { prefixes: [], limit: 500, offset: 0 }))
			.filter((i) => i.tags.length === 0)
			.slice(0, LIST_LIMIT);
		if (!items.length) {
			await this.reply(msg, "Everything has tags.");
			return;
		}
		await this.reply(msg, items.map((i) => `${KIND_ICON[i.kind]} /get_${i.id}  /edit_${i.id}`).join("\n"));
	}

	private async cmdGet(msg: TgMessage, item: Item) {
		const tags = await this.store.tagsOf(item.id);
		const [method, field] = SEND_METHOD[item.kind];
		const noCaption = NO_CAPTION.has(item.kind);
		const caption = noCaption ? {} : { caption: `Item ${item.id}: ${tagLine(tags)}`, parse_mode: "HTML" };
		await this.api.call(method, { chat_id: msg.chat.id, [field]: item.file_id, ...caption });
		if (noCaption) {
			await this.reply(msg, `Item ${item.id}: ${tagLine(tags)}  /edit_${item.id}  /delete_${item.id}`);
		}
	}

	private async cmdDelete(msg: TgMessage, owner: number, id: number | undefined) {
		let item: Item | null = null;
		const replied = msg.reply_to_message && mediaOf(msg.reply_to_message);
		if (id !== undefined) item = await this.store.get(owner, id);
		else if (replied) item = await this.store.findByUnique(owner, replied.file.file_unique_id);
		if (!item) {
			await this.reply(msg, "Which item? Use /delete_ID, or reply /delete to the media.");
			return;
		}
		await this.store.delete(item.id);
		const ids = [item.channel_msg_id, item.tag_msg_id].filter((x): x is number => !!x);
		if (this.cfg.channelId && ids.length) {
			try {
				await this.api.call("deleteMessages", { chat_id: this.cfg.channelId, message_ids: ids });
			} catch (err) {
				console.error("channel delete failed", item.id, err);
			}
		}
		await this.reply(msg, `🗑 Deleted item ${item.id}.`);
	}

	private async onInline(q: TgInlineQuery) {
		if (q.from.id !== this.cfg.ownerId) {
			await this.api.call("answerInlineQuery", {
				inline_query_id: q.id,
				results: [],
				cache_time: 3600,
				is_personal: true,
			});
			return;
		}
		const offset = Number.parseInt(q.offset || "0", 10) || 0;
		const { kind, prefixes } = parseQuery(q.query);
		const items = await this.store.search(q.from.id, {
			prefixes,
			kind,
			limit: INLINE_PAGE + 1,
			offset,
		});
		const page = items.slice(0, INLINE_PAGE);
		const params: Record<string, unknown> = {
			inline_query_id: q.id,
			results: page.map(inlineResult),
			cache_time: 0,
			is_personal: true,
			next_offset: items.length > INLINE_PAGE ? String(offset + INLINE_PAGE) : "",
		};
		if (!page.length && offset === 0) {
			params.button = { text: "Nothing found. Add media in the bot", start_parameter: "add" };
		}
		await this.api.call("answerInlineQuery", params);
	}
}

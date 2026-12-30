// D1 queries. Everything is scoped by owner_id so the schema can hold more than
// one user later, even though the bot only serves its owner today.

export const KINDS = ["sticker", "gif", "video", "photo", "voice", "video_note"] as const;
export type Kind = (typeof KINDS)[number];

export interface Item {
	id: number;
	owner_id: number;
	kind: Kind;
	file_id: string;
	file_unique_id: string;
	channel_msg_id: number | null;
	tag_msg_id: number | null;
	created_at: number;
}

export interface ItemWithTags extends Item {
	tags: string[];
}

/** Upper bound for a prefix range: every string starting with p sorts below it. */
function prefixEnd(p: string): string {
	return p + "\u{10FFFF}";
}

export class Store {
	constructor(private readonly db: D1Database) {}

	async findByUnique(ownerId: number, fileUniqueId: string): Promise<Item | null> {
		return this.db
			.prepare("SELECT * FROM items WHERE owner_id = ? AND file_unique_id = ?")
			.bind(ownerId, fileUniqueId)
			.first<Item>();
	}

	async get(ownerId: number, id: number): Promise<Item | null> {
		return this.db
			.prepare("SELECT * FROM items WHERE owner_id = ? AND id = ?")
			.bind(ownerId, id)
			.first<Item>();
	}

	async insert(ownerId: number, kind: Kind, fileId: string, fileUniqueId: string): Promise<Item> {
		const row = await this.db
			.prepare(
				`INSERT INTO items (owner_id, kind, file_id, file_unique_id, created_at)
				 VALUES (?, ?, ?, ?, ?) RETURNING *`,
			)
			.bind(ownerId, kind, fileId, fileUniqueId, Date.now())
			.first<Item>();
		if (!row) throw new Error("insert returned no row");
		return row;
	}

	async setChannelIds(id: number, fields: { channel_msg_id?: number; tag_msg_id?: number }) {
		if (fields.channel_msg_id !== undefined) {
			await this.db
				.prepare("UPDATE items SET channel_msg_id = ? WHERE id = ?")
				.bind(fields.channel_msg_id, id)
				.run();
		}
		if (fields.tag_msg_id !== undefined) {
			await this.db
				.prepare("UPDATE items SET tag_msg_id = ? WHERE id = ?")
				.bind(fields.tag_msg_id, id)
				.run();
		}
	}

	/** A newer file_id for the same file (Telegram may rotate them). */
	async refreshFileId(id: number, fileId: string) {
		await this.db.prepare("UPDATE items SET file_id = ? WHERE id = ?").bind(fileId, id).run();
	}

	async tagsOf(id: number): Promise<string[]> {
		const { results } = await this.db
			.prepare("SELECT tag FROM tags WHERE item_id = ? ORDER BY rowid")
			.bind(id)
			.all<{ tag: string }>();
		return results.map((r) => r.tag);
	}

	async setTags(id: number, tags: string[]) {
		await this.db.batch([
			this.db.prepare("DELETE FROM tags WHERE item_id = ?").bind(id),
			...tags.map((t) =>
				this.db.prepare("INSERT OR IGNORE INTO tags (item_id, tag) VALUES (?, ?)").bind(id, t),
			),
		]);
	}

	async delete(id: number) {
		await this.db.batch([
			this.db.prepare("DELETE FROM tags WHERE item_id = ?").bind(id),
			this.db.prepare("DELETE FROM pending WHERE item_id = ?").bind(id),
			this.db.prepare("DELETE FROM items WHERE id = ?").bind(id),
		]);
	}

	async setPending(userId: number, itemId: number) {
		await this.db
			.prepare(
				`INSERT INTO pending (user_id, item_id, updated_at) VALUES (?, ?, ?)
				 ON CONFLICT (user_id) DO UPDATE SET item_id = excluded.item_id, updated_at = excluded.updated_at`,
			)
			.bind(userId, itemId, Date.now())
			.run();
	}

	async getPending(userId: number): Promise<number | null> {
		const row = await this.db
			.prepare("SELECT item_id FROM pending WHERE user_id = ?")
			.bind(userId)
			.first<{ item_id: number }>();
		return row?.item_id ?? null;
	}

	async clearPending(userId: number) {
		await this.db.prepare("DELETE FROM pending WHERE user_id = ?").bind(userId).run();
	}

	/**
	 * Items whose tags match every prefix (AND), newest first. With no prefixes,
	 * the newest items.
	 */
	async search(
		ownerId: number,
		opts: { prefixes: string[]; kind?: Kind; limit: number; offset: number },
	): Promise<ItemWithTags[]> {
		const where = ["i.owner_id = ?"];
		const params: unknown[] = [ownerId];
		if (opts.kind) {
			where.push("i.kind = ?");
			params.push(opts.kind);
		}
		for (const p of opts.prefixes) {
			where.push(
				"EXISTS (SELECT 1 FROM tags t WHERE t.item_id = i.id AND t.tag >= ? AND t.tag < ?)",
			);
			params.push(p, prefixEnd(p));
		}
		params.push(opts.limit, opts.offset);
		const { results } = await this.db
			.prepare(
				`SELECT i.*, (SELECT group_concat(tag, ' ')
				   FROM (SELECT tag FROM tags WHERE item_id = i.id ORDER BY rowid)) AS tag_list
				 FROM items i WHERE ${where.join(" AND ")}
				 ORDER BY i.id DESC LIMIT ? OFFSET ?`,
			)
			.bind(...params)
			.all<Item & { tag_list: string | null }>();
		return results.map(({ tag_list, ...item }) => ({
			...item,
			tags: tag_list ? tag_list.split(" ") : [],
		}));
	}

	async countByKind(ownerId: number): Promise<Record<string, number>> {
		const { results } = await this.db
			.prepare("SELECT kind, COUNT(*) AS n FROM items WHERE owner_id = ? GROUP BY kind")
			.bind(ownerId)
			.all<{ kind: string; n: number }>();
		return Object.fromEntries(results.map((r) => [r.kind, r.n]));
	}

	async countUntagged(ownerId: number): Promise<number> {
		const row = await this.db
			.prepare(
				`SELECT COUNT(*) AS n FROM items i WHERE owner_id = ?
				 AND NOT EXISTS (SELECT 1 FROM tags WHERE item_id = i.id)`,
			)
			.bind(ownerId)
			.first<{ n: number }>();
		return row?.n ?? 0;
	}

	async allTags(ownerId: number, limit: number): Promise<{ tag: string; n: number }[]> {
		const { results } = await this.db
			.prepare(
				`SELECT t.tag, COUNT(*) AS n FROM tags t JOIN items i ON i.id = t.item_id
				 WHERE i.owner_id = ? GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT ?`,
			)
			.bind(ownerId, limit)
			.all<{ tag: string; n: number }>();
		return results;
	}
}

-- Media items saved by the owner. file_id is what Telegram needs to resend the
-- file; file_unique_id is stable across bots and is used to spot duplicates.
CREATE TABLE IF NOT EXISTS items (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	owner_id INTEGER NOT NULL,
	kind TEXT NOT NULL,
	file_id TEXT NOT NULL,
	file_unique_id TEXT NOT NULL,
	channel_msg_id INTEGER,
	tag_msg_id INTEGER,
	created_at INTEGER NOT NULL,
	UNIQUE (owner_id, file_unique_id)
);

CREATE INDEX IF NOT EXISTS items_owner_kind ON items (owner_id, kind, id);

CREATE TABLE IF NOT EXISTS tags (
	item_id INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
	tag TEXT NOT NULL,
	PRIMARY KEY (item_id, tag)
);

-- Prefix search on tags ("tag >= ? AND tag < ?") uses this index.
CREATE INDEX IF NOT EXISTS tags_tag ON tags (tag, item_id);

-- The item each user is about to tag (the last media they sent).
CREATE TABLE IF NOT EXISTS pending (
	user_id INTEGER PRIMARY KEY,
	item_id INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

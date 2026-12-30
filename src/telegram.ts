// Minimal Telegram Bot API client and the update types this bot reads.

export interface TgUser {
	id: number;
	username?: string;
	first_name?: string;
}

export interface TgFile {
	file_id: string;
	file_unique_id: string;
}

export interface TgMessage {
	message_id: number;
	chat: { id: number; type: string };
	from?: TgUser;
	text?: string;
	caption?: string;
	sticker?: TgFile;
	animation?: TgFile;
	video?: TgFile;
	photo?: TgFile[];
	voice?: TgFile;
	/** A round video message. Telegram never sets `video` for these. */
	video_note?: TgFile;
	reply_to_message?: TgMessage;
}

export interface TgInlineQuery {
	id: string;
	from: TgUser;
	query: string;
	offset: string;
}

export interface TgUpdate {
	update_id: number;
	message?: TgMessage;
	edited_message?: TgMessage;
	inline_query?: TgInlineQuery;
}

/** The subset of the Bot API the bot calls. Tests pass a fake. */
export interface TgApi {
	call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T>;
}

export class TelegramError extends Error {
	constructor(
		readonly method: string,
		readonly code: number,
		readonly description: string,
	) {
		super(`${method} failed (${code}): ${description}`);
	}
}

export function telegramApi(token: string, fetcher: typeof fetch = fetch): TgApi {
	return {
		async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
			const res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(params),
			});
			const data = (await res.json()) as {
				ok: boolean;
				result?: T;
				error_code?: number;
				description?: string;
			};
			if (!data.ok) {
				throw new TelegramError(method, data.error_code ?? res.status, data.description ?? "");
			}
			return data.result as T;
		},
	};
}

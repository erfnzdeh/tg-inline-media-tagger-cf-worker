# tg-inline-media-tagger-cf-worker

A personal Telegram bot ([@PouriVaultBot](https://t.me/PouriVaultBot)) for tagging stickers, GIFs, videos, photos and voice messages, then finding them with inline search in any chat. It runs on Cloudflare's free tier: one Worker plus one D1 database.

## Using it

1. Send or forward media to the bot, then send its tags (space separated). A caption on the media counts as tags.
2. In any chat, type `@PouriVaultBot cat`. Several words must all match, and each word matches the start of a tag. Add `gif:`, `sticker:`, `video:`, `photo:` or `voice:` to limit the type. An empty query shows the newest items.
3. To change tags, reply to the media with new tags, or send `/edit_ID` and then the tags. `funny cat` replaces the tags, and `+cute -cat` adds or removes them.

Commands: `/list [tag]`, `/listgifs`, `/liststickers`, `/listvideos`, `/listphotos`, `/listvoices`, `/untagged`, `/tags`, `/count`, `/get_ID`, `/edit_ID`, `/delete_ID` (or reply `/delete` to the media), `/cancel`, `/help`.

Only the owner (`OWNER_ID`) can use the bot. Anyone else gets "This is a private bot." and empty inline results.

## How it works

- Telegram calls `POST /webhook` on the Worker, which checks the `X-Telegram-Bot-Api-Secret-Token` header.
- The Worker never downloads files. It stores each file's `file_id` in D1, and inline answers use Telegram's "cached" result types that point at those ids.
- Every new item is copied into a private channel (`CHANNEL_ID`, "Pouri Vault Storage"), followed by a post listing its tags as hashtags. That post is edited when the tags change, and both posts are removed when the item is deleted. The channel is a backup you can browse and search in Telegram itself.
- Tags live in D1 (`migrations/0001_init.sql`). Search is a prefix range query on an index, so it stays cheap as the library grows.

Code: `src/index.ts` (routes), `src/bot.ts` (bot logic), `src/db.ts` (queries), `src/telegram.ts` (Bot API client).

## Development

```bash
npm install
npm test            # unit + integration tests against a local D1, with a fake Telegram API
npm run typecheck
```

Tests read local secrets from `.dev.vars` (see `.dev.vars.example`).

## Deploying

The project uses the `cf` CLI and `cloudflare.config.ts`.

```bash
cf d1 migrations apply c123d4bf-655a-4e62-b826-647165eb453c   # schema changes
cf deploy                                                     # code changes
```

Secrets (`BOT_TOKEN`, `WEBHOOK_SECRET`) are already stored on the Worker and survive deploys. Their source of truth is Bitwarden Secrets Manager (project "Global"): `TELEGRAM_BOT_TOKEN_POURIVAULT` and `TELEGRAM_WEBHOOK_SECRET_POURIVAULT`. To set or change them on the Worker, write them to `.secrets.json` (gitignored) and deploy with it:

```bash
P=06d50d04-1450-4b0e-9b22-b47b0081541e
bws secret list $P | jq '[.[] | select(.key | endswith("_POURIVAULT"))]
  | {BOT_TOKEN: (.[] | select(.key == "TELEGRAM_BOT_TOKEN_POURIVAULT").value),
     WEBHOOK_SECRET: (.[] | select(.key == "TELEGRAM_WEBHOOK_SECRET_POURIVAULT").value)}' > .secrets.json
cf deploy --secrets-file .secrets.json
```

After changing the token, secret or commands, point the bot at the Worker again:

```bash
curl -X POST -H "x-setup-key: $WEBHOOK_SECRET" https://tg-inline-media-tagger.erfnzdeh.workers.dev/setup
```

That sets the webhook (message and inline query updates only) and the command menu. Inline mode itself is switched on in @BotFather with `/setinline`.

## Free tier fit

| Resource | Free limit | This bot |
| --- | --- | --- |
| Worker requests | 100,000/day | One per message or inline keystroke |
| CPU | 10 ms/request | About 1-3 ms |
| D1 reads | 5M rows/day | A search reads a few rows per match |
| D1 writes | 100k rows/day | A few rows per saved item |
| D1 storage | 5 GB | Metadata only; files stay on Telegram |

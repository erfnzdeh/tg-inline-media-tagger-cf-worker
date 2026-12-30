# tg-inline-media-tagger-cf-worker

<p align="center">
  <img src="docs/demo.gif" width="700" alt="Typing the bot's name and a tag in a Telegram chat, then picking a GIF from the results to send it">
</p>

I kept losing good stickers and GIFs in Telegram, so I made a bot that remembers them for me. I send it a sticker, GIF, video, photo, voice message or video message, give it a few tags, and later I type `@MyBot cat` in any chat to find it and send it.

It's a personal bot: each copy serves one person and ignores everyone else. Mine only answers me, so to use it you run your own. It fits in Cloudflare's free tier (one Worker and one D1 database), and there's no server to look after.

## Using it

**Save something.** Send or forward media to the bot, then send its tags in the next message, separated by spaces. If the media has a caption, the caption becomes the tags.

**Find it.** In any chat, type `@YourBot funny cat`. Every word has to match, and each word matches the start of a tag, so `ca` finds `cat`. Add `gif:`, `sticker:`, `video:`, `photo:`, `voice:` or `round:` (video messages) to see only that type. With nothing after the bot's name, you get your newest items.

**Change the tags.** Reply to the media with new tags, or send `/edit_12` and then the tags (12 is the item's number). `funny cat` replaces the old tags, while `+cute -cat` adds one and removes the other.

| Command | What it does |
| --- | --- |
| `/list [tag]` | Newest items, optionally filtered by tag |
| `/listgifs`, `/liststickers`, `/listvideos`, `/listphotos`, `/listvoices`, `/listrounds` | The same, for one type |
| `/untagged` | Items that still need tags |
| `/tags` | Your tags, with counts |
| `/count` | How many items you have |
| `/get_12` | Send item 12 back to you |
| `/edit_12` | Tag item 12 again |
| `/delete_12` | Delete item 12 (or reply `/delete` to the media) |
| `/cancel` | Stop tagging the last item |
| `/help` | A short version of this section |

## Set up your own

You need a Telegram account, a free [Cloudflare account](https://dash.cloudflare.com/sign-up), and a recent Node.js (22.23+, 24.22+ or 26.12+).

### 1. Create the bot

Everything about the bot itself is set up in a chat with [@BotFather](https://t.me/BotFather). Two things are required:

1. Send `/newbot`, then pick a name and a username (it has to end in `bot`). BotFather replies with a token. Save it, and keep it private: anyone who has it controls your bot.
2. Send `/setinline`, choose your bot, and type a placeholder such as `search your tags`. This turns on inline mode, which is off by default, and the placeholder is the hint you see after typing `@YourBot`. Search doesn't work without this step.

These are optional:

| Send | What it's for |
| --- | --- |
| `/setuserpic` | A profile picture, so the bot is easy to spot in your chat list |
| `/setabouttext` | The short text on the bot's profile, such as `My private media tagger` |
| `/setdescription` | The text shown in an empty chat with the bot |
| `/setjoingroups` | Choose **Disable** to keep people from adding the bot to groups. It ignores group messages anyway, and inline search still works in every chat. If you want the backup channel, do this after step 2. |

You can leave the rest alone. In particular, skip `/setcommands`, because step 7 fills in the command menu for you.

### 2. Create a backup channel (optional)

The bot can copy everything you save into a private channel, with the tags as hashtags underneath. That gives you a copy you can scroll through and search in Telegram itself.

If you want it, create a private channel and add your bot as an admin that can post, edit and delete messages.

### 3. Find your ids

The bot needs your numeric Telegram user id, and the channel's id if you made one. Send your bot any message, post anything in the channel, then run this with your token:

```bash
curl "https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates"
```

Your user id is `message.from.id`. The channel's id is `channel_post.chat.id`, and starts with `-100`.

### 4. Get the code and create the database

```bash
git clone https://github.com/erfnzdeh/tg-inline-media-tagger-cf-worker.git
cd tg-inline-media-tagger-cf-worker
npm install
npx cf auth login
npx cf d1 create --name tg-media-tagger
```

The last command prints the new database's id. You need it in the next two steps.

### 5. Put in your own values

The values in `cloudflare.config.ts` are mine, so replace these four:

| Setting | Your value |
| --- | --- |
| `DB` → `id` | The database id from step 4 |
| `OWNER_ID` | Your Telegram user id |
| `BOT_USERNAME` | Your bot's username, without the `@` |
| `CHANNEL_ID` | Your channel's id, or `""` if you skipped the channel |

Then create a file called `.secrets.json` (git already ignores it) with your bot token and a long random string. `openssl rand -hex 32` makes a good one.

```json
{
  "BOT_TOKEN": "<YOUR_TOKEN>",
  "WEBHOOK_SECRET": "<YOUR_RANDOM_STRING>"
}
```

### 6. Deploy

```bash
npx cf d1 migrations apply <YOUR_DATABASE_ID>
npx cf deploy --secrets-file .secrets.json
```

Your Worker now has an address like `https://tg-inline-media-tagger.<your-subdomain>.workers.dev`. Open it in a browser, and it should say it's running.

### 7. Connect Telegram to it

```bash
curl -X POST -H "x-setup-key: <YOUR_RANDOM_STRING>" https://tg-inline-media-tagger.<your-subdomain>.workers.dev/setup
```

This points your bot at the Worker and fills in its command menu. Now send your bot a sticker.

## Changing things later

- **Code or config:** run `npx cf deploy`. The secrets stay on the Worker, so you don't need to send them again.
- **Token or webhook secret:** if your token leaks, send `/revoke` to BotFather to get a new one. Then update `.secrets.json`, deploy with `--secrets-file .secrets.json`, and repeat step 7.
- **Command menu:** edit the list in `src/index.ts`, deploy, and repeat step 7.

Keep the same bot once you've saved things. Telegram's file ids only work for the bot that received them, so a different bot can't send your old items.

## If something doesn't work

- **The bot doesn't reply:** open `https://api.telegram.org/bot<YOUR_TOKEN>/getWebhookInfo`. The `url` should be your Worker's address ending in `/webhook`, and `last_error_message` usually says what went wrong.
- **It says "This is a private bot.":** `OWNER_ID` isn't your user id.
- **Typing `@YourBot` shows nothing:** inline mode is off. Go back to `/setinline` in step 1.
- **Nothing shows up in the channel:** check `CHANNEL_ID` and the bot's admin rights.

Errors also land in the Worker's logs on the Cloudflare dashboard.

## How it works

Telegram sends each message and inline search to the Worker at `/webhook`, along with a secret header that the Worker checks. The Worker never downloads your media. It stores Telegram's id for each file, plus your tags, in D1, and inline results point back to those ids, so the files themselves stay on Telegram.

The code is small: `src/index.ts` has the routes, `src/bot.ts` the bot's logic, `src/db.ts` the queries and `src/telegram.ts` the Telegram client. The tables are in `migrations/0001_init.sql`.

### Does it really fit in the free tier?

For one person, yes:

| Resource | Free limit | What the bot uses |
| --- | --- | --- |
| Worker requests | 100,000 a day | One per message or inline search |
| D1 rows read | 5 million a day | About 2 to 8 per saved item, for each search |
| D1 rows written | 100,000 a day | A few per saved item and tag |
| D1 storage | 500 MB per database | Ids and tags only |

Rows read is the limit you'd reach first, because a search looks through your whole library, and Telegram can send several searches while you type. With 1,000 items, that's roughly 650 to 2,500 searches a day. If you do hit a limit, the bot stops working until it resets at midnight UTC. Nothing you saved is lost.

## Working on the code

```bash
cp .dev.vars.example .dev.vars
npm test
npm run typecheck
```

The tests use a local D1 database and a fake Telegram API, so they don't touch your real bot.

## License

[MIT](LICENSE). Use it, change it, and make it your own.

# windwatcher

windwatcher is a slack bot that tells you how dead a channel is. it's a tiny weather station for your workspace. ask it for a check whenever the silence gets suspicious, or let it post a daily report. it watches the wind so you don't have to.

## commands

- `/windwatcher` shows a private deadness report for the current channel.
- `/windwatcher share` posts the report in the channel.
- `/windwatcher on` shows a private time picker with a "turn on" button for the daily report.
- `/windwatcher on 09:00` sets the daily report time directly.
- `/windwatcher off` turns the daily report off.
- `/windwatcher daily` shows the current daily setting.
- `/windwatcher help` shows usage.

the report counts human messages from the last 30 days (or fewer for a young channel), compares them with the 30 days before when that full period exists, and gives a deadness score from 0 to 100.

here's a sample report for `#general`:

````text
🌬️ #general: breezy
deadness 31/100 · last 30 days
a pleasant breeze. windows open.

```
last human message   2 days ago
messages             42 (was 37 the month before)
people talking       8 of 25 members
messages with reply  31%
longest silence      3 days
```
````

the one-liner changes from day to day. even the forecast has moods.

## create the slack app

1. go to <https://api.slack.com/apps> and create a new app **from an app manifest**.
2. pick your workspace.
3. replace `YOUR_PUBLIC_HOST` in [`manifest.json`](./manifest.json) with your public host, then paste the contents as the manifest.
4. create the app.

the manifest turns off Socket Mode, adds the `/windwatcher` command, and requests only these bot scopes: `commands`, `chat:write`, `channels:history`, `groups:history`, `channels:read`, `groups:read`, `users:read`. it does not use event subscriptions. both the slash command and interactivity send requests to `https://<your-host>/slack/windwatcher/events`.

if you created the Slack app from an older manifest, paste the updated [`manifest.json`](./manifest.json) into your app's **App Manifest** page, because the picker needs interactivity turned on. you can also set the request URL to `https://<your-host>/slack/windwatcher/events` directly in the app's **Slash Commands** and **Interactivity & Shortcuts** settings.

## get the token and signing secret

you need two values in your `.env` file:

- **Bot token** (`SLACK_BOT_TOKEN`, starts with `xoxb-`): in your app settings, go to **OAuth & Permissions**, install the app to your workspace, then copy the **Bot User OAuth Token**.
- **Signing secret** (`SLACK_SIGNING_SECRET`): in your app settings, go to **Basic Information** → **App Credentials** → **Signing Secret**.

keep both private. do not commit them. `PORT` is optional and defaults to `3000`.

## run with docker compose

1. copy the example env file and fill in your token and signing secret:

   ```sh
   cp .env.example .env
   ```

2. start the bot:

   ```sh
   docker compose up -d --build
   ```

3. follow the logs:

   ```sh
   docker compose logs -f
   ```

4. stop it:

   ```sh
   docker compose down
   ```

windwatcher listens on port `3000` (or `PORT` from `.env`) and serves `/slack/windwatcher/events`, so it needs a public HTTPS URL that forwards to that port. Slack sends slash commands, events, and picker button clicks there, so put a reverse proxy or tunnel (like nginx or cloudflared) in front of it and set the request URL in your Slack app to `https://<your-host>/slack/windwatcher/events`. compose publishes `3000:3000`; if you change `PORT`, update the port mapping to match. it only works while the container or process is running.

while it's listening, `GET /slack/windwatcher/healthz` asks Slack (`auth.test`) if the token still works. it returns 200 with the body `ok` if Slack answers and accepts the token, or 503 if not, so you can poke it to see if the station is really awake. the answer is remembered for 30 seconds, so don't poke it any faster than that.

if the token or signing secret is wrong or missing, the container will restart repeatedly. check the reason in the logs with `docker compose logs -f`.

run only one copy of windwatcher per Slack app. if two copies are running, each one can post the daily report. one weather station is enough. two is a tornado.

daily settings are stored in a Docker volume mounted at `/app/data`. `docker compose down` keeps that volume, but `docker compose down -v` deletes it and the daily settings with it.

## run without Docker

you need [Bun](https://bun.sh/) installed.

1. copy the example env file and fill in your token and signing secret:

   ```sh
   cp .env.example .env
   ```

2. install dependencies:

   ```sh
   bun install
   ```

3. start the bot:

   ```sh
   bun start
   ```

windwatcher listens on port `3000` (or `PORT` from `.env`) and serves `/slack/windwatcher/events`, so it needs a public HTTPS URL that forwards to that port. use a reverse proxy or tunnel, and set the request URL in your Slack app to `https://<your-host>/slack/windwatcher/events`. it only works while the process is running. stop it with `ctrl+c`.

### build a standalone binary

you can also build a standalone binary:

```sh
bun run build
```

then run it from the repo folder:

```sh
./dist/windwatcher
```

windwatcher reads `.env` and `data/` from the folder it runs in, so run it from the repo folder. the Docker image uses the same kind of binary, compiled ahead of time by Bun during the build.

## invite the bot

invite windwatcher to any channel you want it to read:

```text
/invite @windwatcher
```

if it is not in the channel, it will ask you to invite it.

## command details

daily times use 24-hour `HH:MM`. `/windwatcher on` shows a private time picker with a "turn on" button. times are in the Slack timezone of the person who sets it. the confirmation tells you which timezone was used. anyone in the channel can change the daily setting. `daily 09:00` and `daily off` still work.

## how the score works

the deadness score is from 0 to 100 (higher means quieter). it is made up of:

- time since the last human message (35%)
- human messages per day (30%)
- share of members talking (20%)
- messages with a human reply (15%)

verdicts:

- 0-24: gale
- 25-49: breezy
- 50-79: barely a breeze
- 80-100: dead calm

a channel with no human messages in the window scores 100. only human messages count. bot posts and system notices are ignored.

## daily reports

- daily reports are off until someone sets them, and each channel has its own setting.
- the bot posts at most once per channel per local date.
- if your machine was asleep or the bot was off at the set time, it posts when it next runs on that same local date. it does not post for earlier dates.
- if you set a time that has already passed today, the daily report starts tomorrow.

## what is stored

daily settings are stored locally in `data/daily.json` (channel ID, time, timezone, and last posted date). windwatcher does not store message text or tokens; already-read threads are remembered only in memory while it runs. `.env` and `data/` are gitignored.

## running the tests

```sh
bun test
bun run typecheck
```

## known limits

- it only works while the container or process is running.
- it misses new replies in threads whose first message is more than 60 days old.
- it reads only channels the bot has been invited to.
- the first report after a restart can take a few minutes in busy channels; later reports are faster because already-read threads are remembered in memory.

## license

[MIT](./LICENSE)

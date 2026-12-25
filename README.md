# windwatcher

windwatcher is a slack bot that tells you how dead a channel is. it's a tiny, shy, dramatic weather kitty reporting live from a windowsill. ask it for a check whenever the silence gets suspicious, or let it post a daily report. it watches the wind so you don't have to.

## commands

- `/windwatcher` shows a private deadness report for the current channel.
- `/windwatcher share` posts the report in the channel.
- `/windwatcher on` shows a private time picker with a "wake me up :3" button for the daily report.
- `/windwatcher on 09:00` sets the daily report time directly.
- `/windwatcher off` turns the daily report off.
- `/windwatcher daily` shows the current daily setting.
- `/windwatcher help` shows usage.

the report counts messages from the last 30 days (or fewer for a young channel), compares them with the 30 days before when that full period exists, and gives a deadness score from 0 to 100. thread replies are counted on the day the thread started, except the latest reply, which is counted on the day it was sent. this includes messages from other bots and channel join notices, because telling them apart would need sender information. the bot's own posts are skipped by their timestamps, but replies under them count.

here's a sample report for `#general`:

````text
🌬️ #general: breezy (=^･ω･^=)
deadness 38/100 · last 30 days
mrrp, a nice breeze. perfect for a windowsill nap :3

```
last peep            2 days ago (dec 23, 14:32)
zoomies o'clock      14:00-17:00 (Asia/Shanghai)
messages             42 (was 37 the month before)
longest nap          3 days
```
````

the last peep shows how long ago it was and the local date and time. the zoomies o'clock is the 3 consecutive local hours with the most messages in the current window. the zoomies o'clock and longest nap only see when threads start and their latest reply. the 3 hours can wrap past midnight, so 22:00-01:00 is possible. channels with fewer than 5 messages in the window show `not enough messages yet`, counting only those timestamps.

the report uses the timezone of the person who ran `/windwatcher` or `/windwatcher share`. if the bot cannot look up that timezone, it uses UTC. daily reports use the timezone saved with the channel's daily setting.

the one-liner changes from day to day. even the forecast has moods.

## unhinged weather report (optional)

windwatcher can ask gemini for a fresh one-line description of how dead a channel is. it takes the place of the usual quip line. it is off by default.

to turn it on, get an api key from [google ai studio](https://aistudio.google.com/) and put it in `.env` as `GEMINI_API_KEY`. set `GEMINI_MODEL` if you want another model. the default is `gemini-3.5-flash-lite`. restart windwatcher. if the key is missing or blank, windwatcher starts normally and uses the built-in quips. if the model name has anything other than letters, digits, dots and dashes, windwatcher exits with an error.

windwatcher sends only these numbers to google's gemini api:

- the deadness score
- the verdict
- the window length in days
- the message count for the window
- the previous window's message count, or `unknown`
- time since the last message, rounded to a short phrase like `2 days`
- the longest silence, rounded to a short phrase like `9 days`
- the busiest hours, like `14:00-17:00`

it never sends the channel name or id, user ids, the timezone, exact timestamps, or any message text or who sent it.

if the description fails, times out, or comes back unusable, windwatcher falls back to the built-in quip for that verdict. a report still goes out for check, share and daily reports. the built-in quips are the fallback.

on the free gemini tier, google may use and review what is sent. keep that in mind before turning it on for a private workspace.

## what it reads

windwatcher reads only `ts`, `latest_reply` and `reply_count` from each message in channel history. it does not ask slack for thread replies.

thread replies are counted on the day the thread started, except the latest reply, which is counted on the day it was sent. the zoomies o'clock and longest nap only see when threads start and their latest reply.

when the gemini one-liner is on, windwatcher also sends the aggregate numbers listed in [unhinged weather report](#unhinged-weather-report-optional) to google's gemini api. it never sends the channel name, channel id, user ids, timezone, exact timestamps or message text.

it never reads, keeps, or logs message text or who sent a message. slack's api still sends text and sender along with each message, because slack has no fields-only option. the bot discards them unused.

when someone runs `/windwatcher`, `/windwatcher share`, or sets a daily time, it looks up that person's timezone. that's why the manifest asks for `users:read`.

whoever runs windwatcher must check their workspace's rules on reading messages before adding it to a channel.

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

keep both private. do not commit them. `PORT` is optional and defaults to `3000`. `GEMINI_API_KEY` and `GEMINI_MODEL` are optional and turn on the gemini one-liner. see [unhinged weather report](#unhinged-weather-report-optional).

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

daily settings and own-post timestamps are stored in a Docker volume mounted at `/app/data`. `docker compose down` keeps that volume, but `docker compose down -v` deletes it and the stored data with it.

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

daily times use 24-hour `HH:MM`. `/windwatcher on` shows a private time picker with a "wake me up :3" button. times are in the Slack timezone of the person who sets it. the confirmation tells you which timezone was used. anyone in the channel can change the daily setting. `daily 09:00` and `daily off` still work.

## how the score works

the deadness score is from 0 to 100 (higher means quieter). it is made up of:

- time since the last message (55%)
- messages per day (45%)

verdicts:

- 0-24: gale
- 25-49: breezy
- 50-79: barely a breeze
- 80-100: dead calm

a channel with no messages in the window scores 100. all messages and counted thread replies count toward the score, including other bots and join notices. the bot's own posts are skipped by their timestamps, but replies under them count.

## daily reports

- daily reports are off until someone sets them, and each channel has its own setting.
- the bot posts at most once per channel per local date.
- if your machine was asleep or the bot was off at the set time, it posts when it next runs on that same local date. it does not post for earlier dates.
- if you set a time that has already passed today, the daily report starts tomorrow.

## what is stored

daily settings are stored locally in `data/daily.json` (channel ID, time, timezone, and last posted date). windwatcher also keeps `data/own-posts.json` with the channel ID and timestamps of its own reports from the last 60 days, so it can skip them. channel snapshots are kept only in memory during a read. windwatcher does not store message text or tokens. `.env` and `data/` are gitignored.

## running the tests

```sh
bun test
bun run typecheck
```

## known limits

- it only works while the container or process is running.
- it misses new replies in threads whose first message is more than 60 days old.
- it reads only channels the bot has been invited to.

## license

[MIT](./LICENSE)

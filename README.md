# group-me-bot

- Run `vercel dev` to run localally.
- Run `vercel --prod` to deploy to production.

## Get a Group Me API Access Token

- Go to https://dev.groupme.com/applications/new
- Set `GROUP_ME_API_ACCESS_TOKEN`

## Sentry (Error Logging)

- Create a project at https://sentry.io and copy the DSN.
- Set `SENTRY_DSN` in your Vercel project environment variables (or `.env` for local).
- API errors are reported to Sentry automatically. Expected/ignored errors (e.g. "No players to nudge.") are not sent.
- To verify: trigger an unexpected error in an API handler and confirm the event appears in your Sentry dashboard.

## Bots

### Create a bot

- Go to https://dev.groupme.com/bots
- Povide \*/group/:group_id/bot_callback as bot callback URL
- Set `GROUP_ME_*_GROUP_ID`
- Set `GROUP_ME_*_BOT_ID`

### Commands

- /poll: creates a yes/no poll.
- `/skip` skips the next poll and sends a reminder when the poll would normally start. Use `/skip silent` to suppress that reminder. Both commands get an immediate confirmation.
- /nudge [count] [rhyme|haiku|mentions]: sends one reminder for eligible members who have not voted. Manual commands default to mentions mode and a count of 1; members with no votes in the last 12 polls are excluded, and the existing vote-likelihood ranking determines who is nudged first. `/nudge 8` (or `/nudge 8 mentions`) sends the selected @names separated by commas, without calling OpenAI. `/nudge 3 haiku` mentions three players followed by one shared haiku in the same post.

### Poetic poll reminders

- Set `OPENAI_API_KEY` in the Vercel environment (and locally when running the bot). Reminders use `gpt-6.1-sol` with low reasoning effort and `service_tier: "fast"` through the OpenAI Responses API. [Fast mode](https://developers.openai.com/api/docs/guides/fast-mode) reduces latency; Sol's Fast token rates are twice Standard.
- Each OpenAI request has a 15-second timeout with SDK retries disabled. Invalid output can trigger one regeneration, so generation may take up to roughly 30 seconds across both attempts. `vercel.json` gives both `bot_callback` and `poll_reminder` a 60-second maximum duration, leaving roughly 30 seconds for GroupMe calls and startup. GroupMe outages can still exhaust that allowance.
- Automatic/API reminders without an explicit mode randomly choose only rhyme or haiku with equal probability. Both poetry modes also choose a random persona from `actions/nudge/instructions-1.md` through `instructions-10.md`. Manual `/nudge` commands default to a comma-separated @name list with no model request; an explicit mode overrides that default.
- Shared rules live in `actions/nudge/poetry-instructions.md`. Both poetry modes start with the exact comma-separated @names, followed by one shared poem for the group: a two-line rhyming couplet or a three-line haiku aiming for 5/7/5 syllables. Names are not sent to OpenAI or fitted into the poem. The poem is capped at 240 characters regardless of recipient count; rhyme and syllable quality depend on the model.
- Scheduled reminders include all eligible nonvoters and the current poll results in a single post, using the two poetry modes only. `/check` still posts results on its own.
- Names and mention positions are inserted by the application. Generated poems are checked for line counts, stray mentions/placeholders, and the remaining space within a 1,000-character message budget after reserving names and poll results. Invalid poems get one regeneration attempt. If generation fails or cannot fit, a single plain voting reminder is used; reminders are never split into per-player posts. If even the full name list cannot fit, the existing API error handling reports the failure instead of dropping players.
- Run `npm test -- --run` and `npx tsc --noEmit` for local verification. Tests mock OpenAI and GroupMe; any live testing must use only the test group, never the Tuesday or Friday production groups.

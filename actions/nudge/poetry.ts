import { readdirSync, readFileSync } from "fs"
import OpenAI from "openai"
import { zodTextFormat } from "openai/helpers/zod"
import { join } from "path"
import { z } from "zod"
import { GroupMeAttachment, GroupMeUser } from "../../types"

export type PoetryMode = "rhyme" | "haiku"

const maxMessageLength = 1000
const maxPoemLength = 240
const poemSchema = z.object({
  lines: z.array(z.string())
})

type Reminder = {
  text: string
  mentions: GroupMeAttachment & { type: "mentions" }
}

// Assemble mentions while inserting names, so duplicate nicknames, substrings,
// and names containing punctuation cannot accidentally mention the wrong player.
export function createMentionsReminder(users: GroupMeUser[], prefix = "") {
  const reminder: Reminder = {
    text: prefix ? `${prefix}\n\n` : "",
    mentions: { type: "mentions", loci: [], user_ids: [] }
  }

  users.forEach((user, index) => {
    if (index > 0) reminder.text += ", "
    const mention = `@${user.nickname}`
    reminder.mentions.loci.push([reminder.text.length, mention.length])
    reminder.mentions.user_ids.push(user.user_id)
    reminder.text += mention
  })

  if (reminder.text.length > maxMessageLength) {
    throw new Error("Reminder exceeds the single-message character budget.")
  }
  return reminder
}

export function createFallbackReminder(users: GroupMeUser[], prefix = "") {
  return createMentionsReminder(
    users,
    [prefix, "Please vote in the soccer poll so we can plan the game!"]
      .filter(Boolean)
      .join("\n\n")
  )
}

export async function createPoeticReminder({
  users,
  mode,
  prefix = ""
}: {
  users: GroupMeUser[]
  mode: PoetryMode
  prefix?: string
}): Promise<Reminder> {
  const reminder = createMentionsReminder(users, prefix)
  const poemBudget = Math.min(maxPoemLength, maxMessageLength - reminder.text.length - 2)
  if (poemBudget <= 0) {
    throw new Error("No room for a poem within the single-message character budget.")
  }

  const personaFiles = readdirSync(__dirname).filter((file) =>
    /^instructions-\d+\.md$/.test(file)
  )
  if (!personaFiles.length) throw new Error("No nudge personas found.")
  const personaFile =
    personaFiles[Math.floor(Math.random() * personaFiles.length)]
  const instructions = [
    readFileSync(join(__dirname, personaFile), "utf-8"),
    readFileSync(join(__dirname, "poetry-instructions.md"), "utf-8")
  ].join("\n\n")

  // Construct lazily so other bot actions still work without an OpenAI key.
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    timeout: 15_000,
    maxRetries: 0
  })
  let validationError = ""
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await client.responses.parse({
      model: "gpt-6.1-sol",
      reasoning: { effort: "low" },
      // @ts-expect-error SDK 4.96 predates the documented Fast tier; it forwards this value unchanged.
      service_tier: "fast",
      instructions,
      input: JSON.stringify({
        mode,
        max_poem_characters: poemBudget,
        correction: validationError
      }),
      text: { format: zodTextFormat(poemSchema, "poll_reminder_poem") },
      max_output_tokens: 2000,
      store: false
    })

    try {
      if (response.status !== "completed" || !response.output_parsed) {
        throw new Error("No complete poem was generated.")
      }
      const { lines } = poemSchema.parse(response.output_parsed)
      const expectedLines = mode === "haiku" ? 3 : 2
      if (
        lines.length !== expectedLines ||
        lines.some((line) => !line.trim() || /[\r\n]/.test(line))
      ) {
        throw new Error(
          `The shared poem must have exactly ${expectedLines} nonempty lines.`
        )
      }
      const poem = lines.map((line) => line.trim()).join("\n")
      if (poem.includes("[[name]]") || poem.includes("@")) {
        throw new Error("Write one shared poem without names, mentions, or placeholders.")
      }
      if (poem.length > poemBudget) {
        throw new Error("Poem exceeds the remaining single-message character budget.")
      }
      return { ...reminder, text: `${reminder.text}\n\n${poem}` }
    } catch (error) {
      validationError = (error as Error).message
    }
  }
  throw new Error(`Could not generate a valid reminder: ${validationError}`)
}

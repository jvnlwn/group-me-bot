import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import handler from "../../api/group/[group_id]/poll_reminder"
import post from "../../bot/post"
import { getGroup } from "../../lib/group"
import { getMemberVote, getNonPolledUsers, getPolls } from "../../lib/poll"
import { captureApiError } from "../../lib/sentry"
import { ActionOptions, GroupMeUser } from "../../types"
import { getCurrentPollResultsText } from "../check/action"
import action, { nudge } from "./action"
import { createPoeticReminder, PoetryMode } from "./poetry"

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }))
vi.mock("openai", () => ({
  default: class {
    responses = { parse }
  }
}))
vi.mock("../../bot/post", () => ({ default: vi.fn() }))
vi.mock("../../lib/group", () => ({ getGroup: vi.fn() }))
vi.mock("../../lib/poll", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/poll")>()),
  getPolls: vi.fn(),
  getNonPolledUsers: vi.fn(),
  getMemberVote: vi.fn()
}))
vi.mock("../../lib/sentry", () => ({ captureApiError: vi.fn() }))
vi.mock("../../lib/schema", () => ({
  getGroupAndBotId: () => ({ groupId: "test-group", botId: "test-bot" })
}))
vi.mock("../check/action", () => ({ getCurrentPollResultsText: vi.fn() }))

const user = (user_id: string, nickname: string): GroupMeUser => ({
  user_id,
  nickname,
  muted: false,
  image_url: ""
})
const sam = user("sam", "Sam")
const may = user("may", "May")
const inactive = user("inactive", "Inactive")
const rhymeLines = [
  "Cast your vote and clear the way,",
  "Help us plan our next match day!"
]
const haikuLines = [
  "Boots wait by the door",
  "Cast your vote and let us know",
  "Will you take the field?"
]
const response = (lines: string[]) => ({
  status: "completed",
  output_parsed: { lines }
})
const options = { botId: "test-bot", groupId: "test-group", count: Infinity }
const command = (text: string): ActionOptions => ({
  botId: "test-bot",
  group_id: "test-group",
  id: "command",
  text,
  attachments: [],
  avatar_url: "",
  created_at: 0,
  name: "Test user",
  sender_id: "test-user",
  sender_type: "user",
  source_guid: "test-command",
  system: false,
  user_id: "test-user"
})

beforeEach(() => {
  vi.resetAllMocks()
  // Fail closed if a test ever reaches a real network call.
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network disabled in tests") }))
  vi.mocked(getGroup).mockResolvedValue({ members: [sam, may, inactive] } as Awaited<ReturnType<typeof getGroup>>)
  vi.mocked(getPolls).mockResolvedValue({ polls: [], continuationToken: null })
  vi.mocked(getNonPolledUsers).mockResolvedValue([may, inactive, sam])
  vi.mocked(getMemberVote).mockResolvedValue({ sam: [1], may: [-1], inactive: [0] })
  vi.mocked(getCurrentPollResultsText).mockResolvedValue("Current Poll Results: 8 Yes, 2 No")
  parse.mockResolvedValue(response(rhymeLines))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("poetic nudges", () => {
  test.each<{ mode: PoetryMode; lines: string[] }>([
    { mode: "rhyme", lines: rhymeLines },
    { mode: "haiku", lines: haikuLines }
  ])("posts one shared $mode poem after all mentions, with a reply", async ({ mode, lines }) => {
    parse.mockResolvedValue(response(lines))
    await nudge({ ...options, mode, messageId: "command-id" })

    expect(parse).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(post).mock.calls[0][0]
    expect(sent.text).toBe(`@Sam, @May\n\n${lines.join("\n")}`)
    expect(sent.text).not.toContain("Inactive")
    expect(sent.attachments).toEqual([
      {
        type: "mentions",
        loci: [[sent.text.indexOf("@Sam"), 4], [sent.text.indexOf("@May"), 4]],
        user_ids: ["sam", "may"]
      },
      { type: "reply", reply_id: "command-id", base_reply_id: "command-id" }
    ])
    const request = parse.mock.calls[0][0]
    expect(request).toMatchObject({
      model: "gpt-6.1-sol",
      reasoning: { effort: "low" },
      service_tier: "fast",
      max_output_tokens: 2000,
      store: false
    })
    expect(JSON.parse(request.input)).toEqual({ mode, max_poem_characters: 240, correction: "" })
    expect(request.instructions).toContain("# Identity")
    expect(request.instructions).toContain("# Poll reminder poetry")
    expect(request.instructions).toContain("5/7/5")
  })

  test.each(["/nudge 2 haiku", "/nudge haiku 2"])("accepts count and mode in %s", async (text) => {
    parse.mockResolvedValue(response(haikuLines))
    await action(command(text))
    expect(JSON.parse(parse.mock.calls[0][0].input).mode).toBe("haiku")
    expect(post).toHaveBeenCalledTimes(1)
  })

  test("manual nudges can explicitly request rhyme", async () => {
    await action(command("/nudge 2 rhyme"))
    expect(JSON.parse(parse.mock.calls[0][0].input).mode).toBe("rhyme")
    expect(post).toHaveBeenCalledTimes(1)
  })

  test("automatic nudges can randomly choose rhyme", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    parse.mockResolvedValue(response(rhymeLines))
    await nudge({ ...options, count: 1 })
    expect(JSON.parse(parse.mock.calls[0][0].input).mode).toBe("rhyme")
    expect(post).toHaveBeenCalledTimes(1)
  })

  test.each([0.5, 0.9, 0.999])("automatic nudges choose haiku, never mentions, for random value %s", async (random) => {
    vi.spyOn(Math, "random").mockReturnValue(random)
    parse.mockResolvedValue(response(haikuLines))
    await nudge(options)
    expect(JSON.parse(parse.mock.calls[0][0].input).mode).toBe("haiku")
    expect(post).toHaveBeenCalledTimes(1)
  })

  test("keeps duplicate, overlapping, and Unicode names mapped to the right IDs", async () => {
    const users = [user("1", "Ann"), user("2", "Anna"), user("3", "Ann"), user("4", "Zoë ⚽️")]
    parse.mockResolvedValue(response(rhymeLines))
    const result = await createPoeticReminder({ users, mode: "rhyme", prefix: "⚽️ Poll results" })
    expect(result.mentions.user_ids).toEqual(["1", "2", "3", "4"])
    expect(result.mentions.loci.map(([start, length]) => result.text.slice(start, start + length))).toEqual(users.map((u) => `@${u.nickname}`))
    expect(new Set(result.mentions.loci.map(([start]) => start)).size).toBe(4)
    expect(result.text).toBe(`⚽️ Poll results\n\n@Ann, @Anna, @Ann, @Zoë ⚽️\n\n${rhymeLines.join("\n")}`)
  })

  test("reserves space for results and mentions when validating the poem budget", async () => {
    const prefix = "P".repeat(900)
    const poemBudget = 1000 - `${prefix}\n\n@Sam, @May\n\n`.length
    parse
      .mockResolvedValueOnce(response(["x".repeat(poemBudget - 1), "y"]))
      .mockResolvedValueOnce(response(["x".repeat(poemBudget - 2), "y"]))

    const result = await createPoeticReminder({ users: [sam, may], mode: "rhyme", prefix })

    expect(parse).toHaveBeenCalledTimes(2)
    expect(JSON.parse(parse.mock.calls[0][0].input).max_poem_characters).toBe(poemBudget)
    expect(result.text).toHaveLength(1000)
    expect(result.mentions.loci.map(([start, length]) => result.text.slice(start, start + length))).toEqual(["@Sam", "@May"])
  })

  test("skips OpenAI when names already consume the message budget", async () => {
    await expect(createPoeticReminder({ users: [user("sam", "S".repeat(999))], mode: "rhyme" })).rejects.toThrow("No room for a poem")
    expect(parse).not.toHaveBeenCalled()
  })

  test.each([
    { label: "name placeholder", lines: ["Vote for the day,", "Come out, [[name]]!"] },
    { label: "extra mention", lines: ["Vote for the day,", "Come out, @Sam!"] },
    { label: "wrong line count", lines: ["Vote today!"] },
    { label: "blank line", lines: ["Vote today!", "   "] },
    { label: "embedded newline", lines: ["Vote\nnow", "Come and play"] },
    { label: "over budget", lines: ["a".repeat(240), "Vote today!"] }
  ])("regenerates a poem with $label before posting", async ({ lines }) => {
    parse.mockResolvedValueOnce(response(lines)).mockResolvedValueOnce(response(rhymeLines))
    await nudge({ ...options, mode: "rhyme" })
    expect(parse).toHaveBeenCalledTimes(2)
    expect(JSON.parse(parse.mock.calls[1][0].input).correction).not.toBe("")
    expect(post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(post).mock.calls[0][0].text).toBe(`@Sam, @May\n\n${rhymeLines.join("\n")}`)
  })

  test.each([
    { label: "refusal", result: { status: "completed", output_parsed: null } },
    { label: "incomplete response", result: { status: "incomplete", output_parsed: null } },
    { label: "invalid lines", result: response([]) }
  ])("falls back to one complete reminder after $label", async ({ result }) => {
    parse.mockResolvedValue(result)
    await nudge({ ...options, mode: "rhyme" })
    expect(post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(post).mock.calls[0][0].text).toContain("Please vote in the soccer poll")
    expect(vi.mocked(post).mock.calls[0][0].attachments?.[0]).toMatchObject({ user_ids: ["sam", "may"] })
    expect(captureApiError).toHaveBeenCalledTimes(1)
  })

  test("posts eight players once after two slow generation attempts", async () => {
    vi.useFakeTimers()
    const users = Array.from({ length: 8 }, (_, i) => user(`player-${i}`, `Player ${i + 1}`))
    vi.mocked(getNonPolledUsers).mockResolvedValue(users)
    vi.mocked(getMemberVote).mockResolvedValue(Object.fromEntries(users.map((u) => [u.user_id, [1]])))
    parse
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(response([])), 14_000)))
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(response(haikuLines)), 14_000)))

    const delivery = nudge({ ...options, mode: "haiku", includePollResults: true })
    await vi.advanceTimersByTimeAsync(14_000)
    expect(parse).toHaveBeenCalledTimes(2)
    expect(post).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(14_000)
    await delivery

    expect(post).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(post).mock.calls[0][0]
    expect(sent.text).toBe(`Current Poll Results: 8 Yes, 2 No\n\n${users.map((u) => `@${u.nickname}`).join(", ")}\n\n${haikuLines.join("\n")}`)
    expect(JSON.parse(parse.mock.calls[0][0].input)).toEqual({ mode: "haiku", max_poem_characters: 240, correction: "" })
    expect(sent.attachments?.[0]).toMatchObject({ user_ids: users.map((u) => u.user_id) })
    expect(captureApiError).not.toHaveBeenCalled()
  })

  test.each(["OpenAI unavailable", "Request timed out."])("falls back once on %s and retains results and reply", async (message) => {
    parse.mockRejectedValue(new Error(message))
    await nudge({ ...options, mode: "rhyme", includePollResults: true, messageId: "command" })
    expect(parse).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(post).mock.calls[0][0]
    expect(sent.text).toBe("Current Poll Results: 8 Yes, 2 No\n\nPlease vote in the soccer poll so we can plan the game!\n\n@Sam, @May")
    expect(sent.attachments?.[0]).toMatchObject({ user_ids: ["sam", "may"] })
    expect(sent.attachments?.[1]).toMatchObject({ type: "reply", reply_id: "command" })
  })

  test("does not try a second post if GroupMe fails", async () => {
    vi.mocked(post).mockRejectedValue(new Error("GroupMe unavailable"))
    await expect(nudge({ ...options, mode: "rhyme" })).rejects.toThrow("GroupMe unavailable")
    expect(post).toHaveBeenCalledTimes(1)
  })

  test("does not generate or post when nobody is eligible for a manual nudge", async () => {
    vi.mocked(getNonPolledUsers).mockResolvedValue([])
    await expect(nudge(options)).rejects.toThrow("No players to nudge.")
    expect(parse).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })
})

describe("mentions-only nudges", () => {
  test.each([0, 0.5, 0.9])("manual nudges default to mentions regardless of random value %s", async (random) => {
    vi.spyOn(Math, "random").mockReturnValue(random)
    await action(command("/nudge 2"))
    expect(post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(post).mock.calls[0][0].text).toBe("@Sam, @May")
    expect(parse).not.toHaveBeenCalled()
  })

  test.each(["/nudge 2", "/nudge 2 mentions", "/nudge mentions 2"])("sends one comma-separated list for %s without OpenAI", async (text) => {
    await action(command(text))

    expect(post).toHaveBeenCalledExactlyOnceWith({
      botId: "test-bot",
      text: "@Sam, @May",
      attachments: [
        { type: "mentions", loci: [[0, 4], [6, 4]], user_ids: ["sam", "may"] },
        { type: "reply", reply_id: "command", base_reply_id: "command" }
      ]
    })
    expect(parse).not.toHaveBeenCalled()
    expect(captureApiError).not.toHaveBeenCalled()
  })

  test.each(["/nudge", "/nudge mentions"])("defaults to one eligible player for %s", async (text) => {
    await action(command(text))
    expect(post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(post).mock.calls[0][0].text).toBe("@Sam")
    expect(parse).not.toHaveBeenCalled()
  })

  test("combines results and eight mentions with exact positions for duplicate and Unicode names", async () => {
    const users = ["Ann", "Anna", "Ann", "Zoë ⚽️", "Sam Reed", "May Blake", "李明", "Jordan King"]
      .map((name, i) => user(`player-${i}`, name))
    vi.mocked(getNonPolledUsers).mockResolvedValue(users)
    vi.mocked(getMemberVote).mockResolvedValue(Object.fromEntries(users.map((u) => [u.user_id, [1]])))
    const prefix = "⚽️ Current Poll Results: 8 Yes, 2 No"
    vi.mocked(getCurrentPollResultsText).mockResolvedValue(prefix)

    await nudge({ ...options, mode: "mentions", includePollResults: true })

    expect(post).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(post).mock.calls[0][0]
    expect(sent.text).toBe(`${prefix}\n\n${users.map((u) => `@${u.nickname}`).join(", ")}`)
    const mentions = sent.attachments?.[0]
    expect(mentions?.type).toBe("mentions")
    if (mentions?.type !== "mentions") throw new Error("Missing mentions attachment")
    expect(mentions.user_ids).toEqual(users.map((u) => u.user_id))
    expect(mentions.loci.map(([start, length]) => sent.text.slice(start, start + length))).toEqual(users.map((u) => `@${u.nickname}`))
    expect(new Set(mentions.loci.map(([start]) => start)).size).toBe(8)
    expect(parse).not.toHaveBeenCalled()
  })

  test("does not split or truncate an oversized mention list", async () => {
    const users = [user("sam", "S".repeat(1000))]
    vi.mocked(getNonPolledUsers).mockResolvedValue(users)
    await expect(nudge({ ...options, mode: "mentions" })).rejects.toThrow("single-message character budget")
    expect(post).not.toHaveBeenCalled()
    expect(parse).not.toHaveBeenCalled()
  })
})

describe("scheduled poll reminders", () => {
  const runHandler = async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    await handler(
      { method: "POST", query: { group_id: "test-group" } } as unknown as Parameters<typeof handler>[0],
      res as unknown as Parameters<typeof handler>[1]
    )
    return res
  }

  test("posts results, all mentions, and one shared poem in one message", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    await runHandler()
    expect(post).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(post).mock.calls[0][0]
    expect(sent.text).toBe(`Current Poll Results: 8 Yes, 2 No\n\n@Sam, @May\n\n${rhymeLines.join("\n")}`)
    expect(sent.attachments?.[0]).toEqual({
      type: "mentions",
      user_ids: ["sam", "may"],
      loci: [[sent.text.indexOf("@Sam"), 4], [sent.text.indexOf("@May"), 4]]
    })
  })

  test("automatically chooses haiku instead of sparse mentions at the upper random range", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.9)
    parse.mockResolvedValue(response(haikuLines))
    await runHandler()
    expect(post).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(post).mock.calls[0][0]
    expect(sent.text).toBe(`Current Poll Results: 8 Yes, 2 No\n\n@Sam, @May\n\n${haikuLines.join("\n")}`)
    expect(sent.attachments?.[0]).toEqual({
      type: "mentions",
      user_ids: ["sam", "may"],
      loci: [[sent.text.indexOf("@Sam"), 4], [sent.text.indexOf("@May"), 4]]
    })
    expect(parse).toHaveBeenCalledTimes(1)
    expect(JSON.parse(parse.mock.calls[0][0].input).mode).toBe("haiku")
  })

  test("posts only results when everyone has voted", async () => {
    vi.mocked(getNonPolledUsers).mockResolvedValue([])
    await runHandler()
    expect(post).toHaveBeenCalledExactlyOnceWith({ botId: "test-bot", text: "Current Poll Results: 8 Yes, 2 No" })
    expect(parse).not.toHaveBeenCalled()
  })

  test("returns once without posting when there is no active poll", async () => {
    vi.mocked(getNonPolledUsers).mockRejectedValue(new Error("No active poll found."))
    const res = await runHandler()
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ message: "No active poll found." })
    expect(post).not.toHaveBeenCalled()
    expect(parse).not.toHaveBeenCalled()
  })
})

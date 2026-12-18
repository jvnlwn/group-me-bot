import { afterEach, expect, test, vi } from "vitest"
import handler from "../../api/group/[group_id]/bot_callback"
import post from "../../bot/post"
import { getPinnedMessages, pinMessage, unpinMessage } from "../../lib/message"
import { GroupMeMessage } from "../../types"
import { createPoll } from "../poll/action"

const ids = { groupId: "group", botId: "bot" }
vi.mock("../../lib/schema", () => ({ getGroupAndBotId: () => ids }))
vi.mock("../../bot/post", () => ({ default: vi.fn() }))
vi.mock("../../lib/poll", () => ({
  getPolls: async () => ({ polls: [] }),
  getActivePoll: async () => undefined
}))
vi.mock("../../lib/message", () => ({
  getPinnedMessages: vi.fn(),
  pinMessage: vi.fn(),
  unpinMessage: vi.fn()
}))
vi.mock("../nudge/action", () => ({ default: vi.fn() }))
vi.mock("../../lib/sentry", () => ({ captureApiError: vi.fn() }))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function callback(body: Partial<GroupMeMessage>) {
  await handler(
    { body: { group_id: ids.groupId, ...body } } as Parameters<typeof handler>[0],
    { status: () => ({ json: vi.fn() }) } as unknown as Parameters<typeof handler>[1]
  )
}

test.each([
  ["/skip", "The next poll will be skipped.", true],
  ["/skip silent", "The next poll will be skipped without a reminder.", false]
] as const)("%s consumes the pin and skips poll creation", async (text, reply, remind) => {
  vi.stubGlobal("fetch", vi.fn())
  await callback({ id: "command", sender_type: "user", text })
  expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: reply }))

  const pin = { id: "pin", sender_type: "bot", text: reply } as GroupMeMessage
  await callback(pin)
  expect(pinMessage).toHaveBeenCalledWith({ groupId: ids.groupId, messageId: pin.id })
  vi.mocked(getPinnedMessages).mockResolvedValue({ messages: [pin], count: 1 })
  vi.mocked(post).mockClear()

  await createPoll({ ...ids, date: 1700000000 })
  expect(fetch).not.toHaveBeenCalled()
  expect(unpinMessage).toHaveBeenCalledWith({ groupId: ids.groupId, messageId: pin.id })
  if (remind) {
    expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: "Reminder: skipping today's poll."
    }))
  } else {
    expect(post).not.toHaveBeenCalled()
  }
})

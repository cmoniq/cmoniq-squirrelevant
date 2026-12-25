/**
 * Regression tests for emptied mid-conversation system messages and empty text blocks after cuts.
 *
 * Reproduces Anthropic HTTP 400 ("system content must contain at least one block" and empty
 * text blocks) when area cuts or terraforms empty Claude Code mid-conversation system messages.
 */

import assert from "node:assert/strict"
import { test } from "node:test"
import { applyContextControl } from "../src/context.js"
import { RIZZSTRUCTIONS_TERRAFORM_KIND } from "../src/rules.js"
import { landmark, sectionEnd, sectionStart } from "./helpers.js"

interface MessageLike {
  readonly role: string
  readonly content: unknown
}

function assertValidAnthropicMessages(messages: readonly MessageLike[]): void {
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    const isSystem = message.role === "system" || message.role === "developer"
    if (typeof message.content === "string") {
      assert.ok(
        message.content.trim().length > 0,
        `messages[${index}] (${message.role}) string content must remain non-empty`,
      )
      continue
    }
    assert.ok(Array.isArray(message.content), `messages[${index}] content must be string or array`)
    assert.ok(
      message.content.length > 0,
      `messages[${index}] (${message.role}) content array must contain at least one block`,
    )
    for (const part of message.content as Array<Record<string, unknown>>) {
      if (part["type"] === "text") {
        assert.ok(
          typeof part["text"] === "string" && part["text"].trim().length > 0,
          `messages[${index}] (${message.role}) text block must remain non-empty`,
        )
      }
    }
    if (isSystem) {
      assert.ok(
        (message.content as Array<Record<string, unknown>>).some(
          (part) => part["type"] !== "text" || (typeof part["text"] === "string" && part["text"].trim().length > 0),
        ),
        `messages[${index}] (${message.role}) must contain at least one non-empty block`,
      )
    }
  }
}

test("TST-SRT-001/003: area cut spanning mid-conversation role:system messages drops emptied system messages and empty text blocks", () => {
  const body = {
    model: "claude-opus-5-6",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              landmark("rattorney.message", "msg-1", "cmon-rattorney-111111111111"),
              "start of closed area",
              landmark("rattorney.request", "req-1", "cmon-rattorney-222222222222"),
              "request text",
            ].join("\n"),
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "internal reasoning", signature: "sig-1" },
          { type: "text", text: "assistant text inside closed area" },
          { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "file.ts" }],
      },
      {
        role: "system",
        content: [
          {
            type: "text",
            text: "Explanatory output style is active. Remember to follow the specific guidelines for this style.",
          },
        ],
      },
      {
        role: "system",
        content: "# Environment update\n - Primary working directory: /tmp/worktree",
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "plain assistant reply completely inside closed area" }],
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              landmark("rattorney.decision", "req-1", "cmon-rattorney-333333333333"),
              "next active turn",
            ].join("\n"),
          },
        ],
      },
    ],
  }

  applyContextControl(body, { keepKinds: [] })
  const messages = body.messages as MessageLike[]

  // Both emptied mid-conversation role:system messages must be dropped completely.
  assert.equal(
    messages.filter((message) => message.role === "system").length,
    0,
    "emptied mid-conversation role:system messages must be removed",
  )

  // Multi-block assistant message drops only its emptied text block and preserves thinking + tool_use.
  const toolAssistant = messages[1]!
  assert.equal(toolAssistant.role, "assistant")
  const toolAssistantBlocks = toolAssistant.content as Array<Record<string, unknown>>
  assert.deepEqual(
    toolAssistantBlocks.map((block) => block["type"]),
    ["thinking", "tool_use"],
  )

  // Plain-text-only assistant message remains present for user/assistant alternation with non-empty placeholder.
  const plainAssistant = messages[3]!
  assert.equal(plainAssistant.role, "assistant")
  assert.equal(messages[2]!.role, "user")
  assert.equal(messages[4]!.role, "user")

  assertValidAnthropicMessages(messages)
})

test("TST-SRT-016: terraform-only mid-conversation role:system message is removed and partial system blocks keep surviving text", () => {
  const secId = "cmon-rizzstructions-aaaaaaaaaaaa"
  const tfOnlyId = "cmon-rizzstructions-bbbbbbbbbbbb"
  const tfPartialId = "cmon-rizzstructions-cccccccccccc"

  const body = {
    model: "claude-opus-5-6",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              sectionStart("rizzstructions.skill", "skill:alpha", secId),
              "old skill instructions",
              sectionEnd(secId),
              "user prompt",
            ].join("\n"),
          },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "acknowledged" }],
      },
      {
        role: "system",
        content: [
          {
            type: "text",
            text: [
              sectionStart(RIZZSTRUCTIONS_TERRAFORM_KIND, "skill:alpha", tfOnlyId),
              '[terraform] "skill:alpha" removed',
              sectionEnd(tfOnlyId),
            ].join("\n"),
          },
        ],
      },
      {
        role: "system",
        content: [
          {
            type: "text",
            text: [
              sectionStart(RIZZSTRUCTIONS_TERRAFORM_KIND, "skill:beta", tfPartialId),
              '[terraform] "skill:beta" removed',
              sectionEnd(tfPartialId),
            ].join("\n"),
          },
          {
            type: "text",
            text: "# Environment update\n - Primary working directory: /tmp",
          },
        ],
      },
      {
        role: "user",
        content: [{ type: "text", text: "continue" }],
      },
    ],
  }

  applyContextControl(body, { keepKinds: [] })
  const messages = body.messages as MessageLike[]

  const systemMessages = messages.filter((message) => message.role === "system")
  assert.equal(systemMessages.length, 1, "terraform-only system message must be dropped while partial system stays")
  const keptBlocks = systemMessages[0]!.content as Array<Record<string, unknown>>
  assert.equal(keptBlocks.length, 1, "emptied text block inside surviving system message must be dropped")
  assert.match(String(keptBlocks[0]!["text"]), /# Environment update/)

  assertValidAnthropicMessages(messages)
})

test("TST-SRT-003: untouched messages with pre-existing empty content are not altered when untouched by cuts", () => {
  const body = {
    model: "claude-opus-5-6",
    messages: [
      { role: "system", content: [] },
      { role: "user", content: "plain turn without marks" },
    ],
  }
  const before = JSON.stringify(body)
  applyContextControl(body, { keepKinds: [] })
  assert.equal(JSON.stringify(body), before)
})

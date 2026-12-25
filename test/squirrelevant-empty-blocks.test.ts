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

const THINKING_BLOCK_TYPES = new Set(["thinking", "redacted_thinking"])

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
    const blocks = message.content as Array<Record<string, unknown>>
    for (const part of blocks) {
      if (part["type"] === "text") {
        assert.ok(
          typeof part["text"] === "string" && part["text"].trim().length > 0,
          `messages[${index}] (${message.role}) text block must remain non-empty`,
        )
      }
      if (part["type"] === "tool_result") {
        const inner = part["content"]
        if (typeof inner === "string") {
          assert.ok(
            inner.trim().length > 0,
            `messages[${index}] tool_result string content must remain non-empty (is_error=${String(part["is_error"])})`,
          )
        } else if (Array.isArray(inner)) {
          assert.ok(
            inner.length > 0,
            `messages[${index}] tool_result array content must contain at least one block (is_error=${String(part["is_error"])})`,
          )
          for (const child of inner as Array<Record<string, unknown>>) {
            if (child["type"] === "text") {
              assert.ok(
                typeof child["text"] === "string" && child["text"].trim().length > 0,
                `messages[${index}] tool_result inner text block must remain non-empty`,
              )
            }
          }
        }
      }
    }
    if (message.role === "assistant") {
      assert.ok(
        blocks.some((part) => !THINKING_BLOCK_TYPES.has(String(part["type"]))),
        `messages[${index}] (assistant) must contain at least one non-thinking block`,
      )
    }
    if (isSystem) {
      assert.ok(
        blocks.some(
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

test("TST-SRT-001/003: area cut spanning is_error tool_results, thinking+text assistant turns, and role:tool keeps valid non-empty shapes", () => {
  const body = {
    model: "claude-opus-5-6",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              landmark("rattorney.message", "msg-10", "cmon-rattorney-444444444444"),
              "start of closed area",
              landmark("rattorney.request", "req-10", "cmon-rattorney-555555555555"),
              "request text",
            ].join("\n"),
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "toolu_err_str", name: "Bash", input: { command: "python3 missing.py" } },
          { type: "tool_use", id: "toolu_err_arr", name: "mcp__rattorney__read_request", input: {} },
          { type: "tool_use", id: "toolu_err_img", name: "Read", input: { path: "shot.png" } },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_err_str",
            is_error: true,
            content: "Exit code 1\nTraceback (most recent call last):\nKeyError: 'timestamp'",
          },
          {
            type: "tool_result",
            tool_use_id: "toolu_err_arr",
            is_error: true,
            content: [{ type: "text", text: "REFUSED: request reading rejected" }],
          },
          {
            type: "tool_result",
            tool_use_id: "toolu_err_img",
            is_error: true,
            content: [
              { type: "text", text: "image read error detail" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
            ],
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "deep reasoning", signature: "sig-keep" },
          { type: "text", text: "assistant answer inside closed area without tool_use" },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_openai_1",
        content: "Exit code 1\nopenai tool error inside closed area",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              landmark("rattorney.decision", "req-10", "cmon-rattorney-666666666666"),
              "next active turn",
            ].join("\n"),
          },
        ],
      },
    ],
  }

  applyContextControl(body, { keepKinds: [] })
  const messages = body.messages as MessageLike[]

  const toolResults = messages[2]!.content as Array<Record<string, unknown>>
  assert.equal(toolResults[0]!["is_error"], true)
  assert.equal(toolResults[0]!["content"], "[pruned]")

  assert.equal(toolResults[1]!["is_error"], true)
  assert.deepEqual(toolResults[1]!["content"], [{ type: "text", text: "[pruned]" }])

  assert.equal(toolResults[2]!["is_error"], true)
  assert.deepEqual(toolResults[2]!["content"], [
    { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
  ])

  const thinkingAssistant = messages[3]!.content as Array<Record<string, unknown>>
  assert.deepEqual(
    thinkingAssistant.map((block) => block["type"]),
    ["thinking", "text"],
  )
  assert.equal(thinkingAssistant[0]!["signature"], "sig-keep")
  assert.equal(thinkingAssistant[1]!["text"], "[pruned]")

  assert.equal(messages[4]!.role, "tool")
  assert.equal(messages[4]!.content, "[pruned]")

  assertValidAnthropicMessages(messages)
})

test("TST-SRT-003: untouched messages with pre-existing empty content are not altered when untouched by cuts", () => {
  const body = {
    model: "claude-opus-5-6",
    messages: [
      { role: "system", content: [] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ok", content: "" }] },
      { role: "assistant", content: [{ type: "thinking", thinking: "raw", signature: "sig-raw" }] },
      { role: "user", content: "plain turn without marks" },
    ],
  }
  const before = JSON.stringify(body)
  applyContextControl(body, { keepKinds: [] })
  assert.equal(JSON.stringify(body), before)
})

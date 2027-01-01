---
title: "PRQ-SRT-002 — The context of every model call is optimized for efficiency and readability"
sidebar_position: 2
description: "squirrelevant cuts what is no longer relevant for future work."
draft_state: reviewed
reviewed_by: The developer
reviewed: 2026-12-07
---

# PRQ-SRT-002 — The context of every model call is optimized for efficiency and readability

> **Vision:** [VIS-SRT-001](../vision/VIS-SRT-001-lean-lossless-model-context.md)

## Statement

squirrelevant shall optimize the context of every model call for efficiency and readability.

## Rationale

the developer's two benefits: *"a structure the agent can use to make use of the context"* and *"a structure that can be
used to keep the context slim"*. In the analysis of 2026-12-07, closed requests held 77 % (OpenCode) to 98 %
(Claude Code) of the content. Tool traffic, thinking and injected instructions made up 88 to 94 % of that. The
median call carried 142k tokens (OpenCode) and 233k tokens (Claude Code).

## Scope

**In this version:**

- Efficiency: squirrelevant cuts what is no longer relevant for future work. It reads this from the structure
  that the tools write into the context (PRQ-HRN-005), and it decides it by rules of its own.
- Readability: where squirrelevant cuts, it leaves a short note that says what was cut and where it is kept
  (PRQ-SRT-003).
- Deterministic: the rules decide, not a model (the developer: *"I want purely deterministic context pruning for now"*).
  Context without structure stays as it is, except where configured standalone byte/age rules (SRQ-SRT-012), explicit high-pressure deep-clean rules including aged bulky assistant messages (SRQ-SRT-021), or internal tool-marker filtering (SRQ-SRT-003) apply.
- The context changes only when an eligible cut is applied at a cache-aware epoch (SRQ-SRT-011) or high-pressure deep-clean boundary (SRQ-SRT-021), or when internal tool markers are stripped (SRQ-SRT-003), never on every call, so the prompt cache holds
  (the developer: *"great point, we have to keep that in mind"*).
- Compaction coordination: squirrelevant exposes per-session status, live-verified recall pointers, epoch reset, and high-pressure compaction advisories (SRQ-SRT-019, SRQ-SRT-020, SRQ-SRT-021) so agentic IDEs preserve only active recall IDs across compaction and compact timely once lossless pruning is exhausted.

**Not in scope:** summaries written by squirrelevant itself; writing the structure into the context (PRQ-HRN-005).

## Who decides

squirrelevant alone decides what is cut (the developer: *"only squirrelevant decides what is cut"*). The area and
section rules are declared in [the context specification](../context.md) and enforced by squirrelevant; the
developer configures `keepKinds`, which standalone rules are enabled, the cache-aware timing knobs, optional
per-route/per-model `pressure` thresholds, and `compaction.maxPreservedRecallIds`.

## Success evidence

- Fewer input tokens per call than the callers sent, with the share read from the prompt cache kept.
- The agents finish their tasks as well as before.
- An agent asked about earlier work finds what stays of it, and the note that says where the rest is.

[UC-SRT-001](../use-cases/UC-SRT-001-send-every-model-call-with-only-the-context-that-is-still-relevant.md) and its system requirements.

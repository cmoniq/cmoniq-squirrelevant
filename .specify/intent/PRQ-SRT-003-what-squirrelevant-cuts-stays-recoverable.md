---
title: "PRQ-SRT-003 — What squirrelevant cuts from the context stays recoverable"
sidebar_position: 3
description: "Nothing that squirrelevant cuts is lost."
draft_state: reviewed
reviewed_by: The developer
reviewed: 2026-12-07
---

# PRQ-SRT-003 — What squirrelevant cuts from the context stays recoverable

> **Vision:** [VIS-SRT-001](../vision/VIS-SRT-001-lean-lossless-model-context.md)

## Statement

What squirrelevant cuts from the context shall stay recoverable.

## Rationale

Compaction loses what it drops. sleev says so itself: *"Simple compaction just loses information"*. The caller's
own history is not enough: it belongs to the caller, which can compact or delete it (Claude Code deletes its
transcripts after 30 days by default), and PRQ-SRT-001 makes the control independent of the caller.

## Scope

**In this version,** what squirrelevant cuts is not lost in three ways:

- squirrelevant keeps what it cuts, under the ids of the context anchors, landmarks, or tool-call ids (for standalone cuts, SRQ-SRT-012) that mark it.
- The note that takes its place in the context names those ids (PRQ-SRT-002).
- The developer gets the full original back by those ids.

**Not in scope:** bringing what was cut back into the context when the agent asks for it (a later version).

## Who decides

The developer decides how long squirrelevant keeps what it cut.

## Success evidence

For every note in a context that was sent, the full original can be fetched by the ids that the note names, also
after the caller has deleted its own history. [UC-SRT-001](../use-cases/UC-SRT-001-send-every-model-call-with-only-the-context-that-is-still-relevant.md) and its system requirements.

---
title: "PRQ-SRT-001 — The context of every model call is always controlled - independently of the caller"
sidebar_position: 1
description: "Every model call on the developer's machine passes the control of squirrelevant."
draft_state: reviewed
reviewed_by: The developer
reviewed: 2026-12-07
---

# PRQ-SRT-001 — The context of every model call is always controlled - independently of the caller

> **Vision:** [VIS-SRT-001](../vision/VIS-SRT-001-lean-lossless-model-context.md)

## Statement

The context of every model call on the developer's machine shall always be controlled, independently of the
caller.

## Rationale

the developer: *"why not full, independent context control?"*, and *"always means: for every agent and every other model
call, and on every call as well"*. Each agent compacts by its own rules, and only when its context is almost
full. A hook can add to the context, but it can't take anything out.

## Scope

Every model call on the developer's machine: the sessions of the coding agents and the direct calls of the
developer's tools.

**In this version:** a gateway in front of the model providers and in front of quotapus (the developer: *"then
honestly, I want the gateway"*).

**Not in scope:** other machines.

## Who decides

The developer switches the control on and off, for all callers at once (the developer: *"ok, we can keep the switch"*).
No caller can switch it, and no caller can send a call around the control.

## Success evidence

- Every model call on the machine passed the control. The calls recorded by squirrelevant match the calls in the
  agents' transcripts and in the usage of quotapus.
- The same rules hold in Claude Code, in OpenCode and in the calls of the tools.
- With the switch off, every caller works as before.

[UC-SRT-002](../use-cases/UC-SRT-002-control-the-context-of-every-model-call-with-one-switch.md) and its system requirements.

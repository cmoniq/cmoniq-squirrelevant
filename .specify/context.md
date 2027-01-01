---
title: "Context specification — squirrelevant"
sidebar_position: 2
description: "The area rules and the section rules of squirrelevant."
draft_state: reviewed
reviewed_by: The developer
reviewed: 2026-12-07
---

# Context specification — squirrelevant

The marks are written as SRQ-HRN-101 states.

squirrelevant writes no context sections and no landmarks in this version.

## Forwarded tool results and terraforms

With context control enabled, the gateway evaluates the rules below on the original input.
It then omits resolved rattorney landmarks and both anchors of each resolved rattorney task
section from tool results, even if no cut is due, and omits every resolved terraform mark
(`<tool>.terraform` section or landmark) from the forwarded call while leaving it in the
session transcript (SRQ-SRT-003, SRQ-SRT-016). Filtering alone leaves the payload intact
and creates no recall entry. Unpaired anchors remain text (SRQ-SRT-006).

## Area rules

| Area rule | Landmark kind | Condition at the start | Condition at the end | State |
|---|---|---|---|---|
| `rattorney` | `rattorney.message` | always holds | never holds | implemented |
| | `rattorney.decision` | always holds | always holds | |
| | `rattorney.request`, `rattorney.question`, `rattorney.validation`, `rattorney.commit` | a later landmark of the kind `rattorney.decision` has the same origin | the same | |

## Section rules

| Section kind | No longer relevant when | State |
|---|---|---|
| `rattorney.task` | a later context section of the kind `rattorney.task` has the same origin | implemented |
| `rizzstructions.skill` | a later context section of the kind `rizzstructions.skill` has the same origin, or a later `rizzstructions.terraform` has the same origin | implemented |
| `rizzstructions.reminder` | a later context section of the kind `rizzstructions.reminder` has the same origin, or a later `rizzstructions.terraform` has the same origin | implemented |
| `rizzstructions.handbook` | a later context section of the kind `rizzstructions.handbook` has the same origin, or a later `rizzstructions.terraform` has the same origin | implemented |
| `rizzstructions.manual` | a later context section of the kind `rizzstructions.manual` has the same origin, or a later `rizzstructions.terraform` has the same origin | implemented |
| `rizzstructions.domain` | a later context section of the kind `rizzstructions.domain` has the same origin, or a later `rizzstructions.terraform` has the same origin | implemented |
| `rizzstructions.instruction` | a later context section of the kind `rizzstructions.instruction` has the same origin, or a later `rizzstructions.terraform` has the same origin | implemented |

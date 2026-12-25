/**
 * The body of a call as the control of the context leaves it.
 *
 * The control reads the body of the call, so a body that is not JSON cannot be read and
 * travels as it came. What the control cuts is kept in the store of the configuration, so
 * that the developer can get it back by the ids of its note (SRQ-SRT-005). The cuts that the
 * epoch of the session holds are not applied yet, and the gateway logs them (SRQ-SRT-011).
 */

import type { CacheKnobs } from "./cache-config.js"
import type { SquirrelevantConfig } from "./config.js"
import { isRecord } from "./config-values.js"
import { applyContextControl } from "./context.js"
import type { CacheEpochs, EpochFlushRollback } from "./epoch.js"
import { reportNote, reportWarning } from "./logging/output.js"
import { mergeDeepStandalone, resolvePressureThresholds, type PressureThresholds } from "./pressure-config.js"
import { RecallStore } from "./recall-store.js"

/** What the control of the context made of a call. */
export interface ControlledCall {
  /** The body of the call as it is forwarded. */
  readonly body: Buffer
  /** The cuts that this call applied. */
  readonly cuts: number
  /** The cuts that this call holds (SRQ-SRT-011). */
  readonly cutsDeferred: number
  /** Whether the epoch of the session flushed its holds in this call (SRQ-SRT-011). */
  readonly epochFlushed: boolean
  /** Resolved pressure thresholds for this route and model, when configured (SRQ-SRT-021). */
  readonly pressure?: PressureThresholds
  /** Pre-flush epoch snapshot captured when `epochFlushed` is true so HTTP 400 can roll it back. */
  readonly flushRollback?: EpochFlushRollback
}

/** What the control needs to know about the call it controls. */
export interface ControlInput {
  /** The body of the call as it arrived. */
  readonly body: Buffer
  /** Pre-parsed JSON body when already decoded by the caller, avoiding a second parse. */
  readonly parsedBody?: unknown
  /** The configuration of the gateway. */
  readonly config: SquirrelevantConfig
  /** The path of the call, as the caller sent it. */
  readonly path: string
  /** The session of the call. */
  readonly session: string | null
  /** The cache knobs of the route of the call. */
  readonly knobs: CacheKnobs
  /** The epochs of the sessions of the gateway. */
  readonly epochs: CacheEpochs
}

/**
 * Controls the context of a call and gives the body back as it is forwarded.
 */
export function controlCall(input: ControlInput): ControlledCall {
  const { body, parsedBody, config, path, session, knobs, epochs } = input
  try {
    const context = parsedBody !== undefined ? parsedBody : (JSON.parse(body.toString("utf8")) as unknown)
    const model = isRecord(context) && typeof context["model"] === "string" ? context["model"] : undefined
    const pressure = resolvePressureThresholds(knobs.pressure, model)
    const deepActive = epochs.isDeepCleanActive(session, pressure)
    const standalone =
      deepActive && pressure ? mergeDeepStandalone(config.standalone, pressure.deepStandalone) : config.standalone
    const agedAssistant = deepActive && pressure ? pressure.deepStandalone.agedAssistantMessages : undefined
    const store = new RecallStore(config.storePath, config.retentionSeconds)
    let cuts = 0
    let cutsDeferred = 0
    let epochFlushed = false
    let flushRollback: EpochFlushRollback | undefined
    const controlled = applyContextControl(context, {
      keepKinds: config.keepKinds,
      store,
      epoch: epochs,
      knobs,
      standalone,
      ...(agedAssistant ? { agedAssistant } : {}),
      ...(pressure ? { pressure } : {}),
      sessionKey: session,
      bytesIn: body.length,
      onNoUnits: () => {
        if (session && pressure) epochs.recordNoCutPressureCheck(session, pressure)
      },
      onCut: (recovered) => {
        cuts = recovered.length
        if (session) {
          epochs.recordAppliedCuts(
            session,
            recovered
              .filter((cut) => cut.ids.length > 0)
              .map((cut) => ({
                id: cut.ids[0]!,
                kind: cut.kind,
                summary: cut.summary ?? `${cut.kind} (${cut.ids[0]!})`,
              })),
          )
        }
      },
      onDecision: (decision) => {
        cutsDeferred = decision.held.length
        epochFlushed = decision.flushed
        flushRollback = decision.flushRollback
        if (decision.flushed) {
          reportNote("the cuts that the session held were flushed", "squirrelevant.epoch.flushed", {
            path,
            session,
            reason: decision.flushReason,
            cuts: decision.apply.length,
            held_bytes: decision.heldBytes,
          })
        }
        if (decision.compacted) {
          reportNote(
            "the cuts that the session held were dropped; the payload of the call shrank",
            "squirrelevant.epoch.reset",
            { path, session },
          )
        }
      },
    })
    return {
      body: Buffer.from(JSON.stringify(controlled), "utf8"),
      cuts,
      cutsDeferred,
      epochFlushed,
      ...(pressure ? { pressure } : {}),
      ...(flushRollback ? { flushRollback } : {}),
    }
  } catch (reason) {
    const cause = reason instanceof Error ? reason : new Error(String(reason))
    reportWarning(
      "the context of the call could not be controlled; forwarding unchanged",
      "squirrelevant.context.failed",
      cause,
      { path, bytes_in: body.length },
    )
    return { body, cuts: 0, cutsDeferred: 0, epochFlushed: false }
  }
}

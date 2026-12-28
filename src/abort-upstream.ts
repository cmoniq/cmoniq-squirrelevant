import type { ServerResponse } from "node:http"
import { callNextHop, type NextHopCall, type NextHopResult, type NextHopPool } from "./next-hop.js"

/**
 * Ties one upstream call's abort signal to both gateway shutdown and premature caller disconnect.
 *
 * Watching `response.once("close")` before response headers arrive ensures that a caller hanging
 * up before the first upstream byte cancels the upstream request right away.
 */
export function bindCallAbort(
  response: ServerResponse,
  shutdown: AbortSignal,
): { readonly signal: AbortSignal; readonly detach: () => void } {
  const controller = new AbortController()
  const onShutdown = () => controller.abort(shutdown.reason ?? new Error("gateway shutting down"))
  const onResponseClose = () => {
    if (!response.writableEnded) controller.abort(new Error("caller disconnected"))
  }
  if (shutdown.aborted) {
    onShutdown()
  } else if (response.destroyed && !response.writableEnded) {
    onResponseClose()
  } else {
    shutdown.addEventListener("abort", onShutdown, { once: true })
    response.once("close", onResponseClose)
  }
  return {
    signal: controller.signal,
    detach: () => {
      shutdown.removeEventListener("abort", onShutdown)
      response.off("close", onResponseClose)
    },
  }
}

/**
 * Forwards one request through `callNextHop` while detaching shutdown and caller-hangup
 * listeners as soon as the upstream call fails or its response stream finishes.
 */
export async function abortableNextHop(params: {
  readonly response: ServerResponse
  readonly shutdown: AbortSignal
  readonly pool: NextHopPool
  readonly fetchImpl?: typeof fetch
  readonly timeoutSeconds: number
  readonly call: Omit<NextHopCall, "timeoutSeconds" | "fetchImpl" | "dispatcher" | "signal">
}): Promise<NextHopResult> {
  const callAbort = bindCallAbort(params.response, params.shutdown)
  const outcome = await callNextHop({
    ...params.call,
    timeoutSeconds: params.timeoutSeconds,
    fetchImpl: params.fetchImpl,
    dispatcher: params.fetchImpl ? undefined : params.pool.get(params.timeoutSeconds),
    signal: callAbort.signal,
  })
  if (!outcome.ok) {
    callAbort.detach()
    return outcome
  }
  return {
    ...outcome,
    release: () => {
      callAbort.detach()
      outcome.release()
    },
  }
}

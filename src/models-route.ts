import type { IncomingMessage, ServerResponse } from "node:http"
import { abortableNextHop } from "./abort-upstream.js"
import { resolveModelsRoute, type SquirrelevantConfig } from "./config.js"
import { reportDebug, reportNote, reportWarning } from "./logging/output.js"
import { isExpectedAbortError, type NextHopPool, writeAnswer } from "./next-hop.js"
import { nextHopRefusal, routeRefusal } from "./refusals.js"

export interface ModelsRouteContext {
  readonly config: SquirrelevantConfig
  readonly shutdown: AbortSignal
  readonly pool: NextHopPool
  readonly fetchImpl?: typeof fetch
  readonly answerJson: (response: ServerResponse, status: number, body: unknown) => void
}

/** Forwards read-only `GET` model-list probes transparently without emitting model-call telemetry. */
export async function handleModelsRequest(
  path: string,
  query: string,
  request: IncomingMessage,
  response: ServerResponse,
  context: ModelsRouteContext,
): Promise<void> {
  const route = resolveModelsRoute(path, context.config)
  if (!route) {
    const message = routeRefusal(path)
    reportDebug(message, "squirrelevant.models.not_found", { path })
    context.answerJson(response, 404, { error: { kind: "not_found", message } })
    return
  }
  const outcome = await abortableNextHop({
    response,
    shutdown: context.shutdown,
    pool: context.pool,
    fetchImpl: context.fetchImpl,
    timeoutSeconds: context.config.timeoutSeconds,
    call: {
      method: "GET",
      baseUrl: route.nextHop,
      path: `${route.upstreamPath}${query}`,
      headers: request.headers,
    },
  })
  if (!outcome.ok) {
    if (isExpectedAbortError(outcome.cause)) {
      reportNote("the models call ended after an expected abort", "squirrelevant.models.aborted", {
        path,
        next_hop: route.nextHop,
        reason: outcome.cause.message,
      })
      if (!response.destroyed && !response.writableEnded) response.destroy()
      return
    }
    const message = nextHopRefusal(outcome.reason, route.nextHop)
    reportWarning(message, "squirrelevant.models.failed", outcome.cause, { path, next_hop: route.nextHop })
    context.answerJson(response, 502, { error: { kind: "next_hop_unreachable", message } })
    return
  }
  await writeAnswer(response, outcome.response, outcome.release, path)
  reportDebug("the next hop answered the model-list call", "squirrelevant.models.answered", {
    path,
    next_hop: route.nextHop,
    status: outcome.response.status,
  })
}

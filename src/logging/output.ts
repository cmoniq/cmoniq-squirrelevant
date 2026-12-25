import { getLogger } from "./logger.js"

/**
 * Writes the result of a command to stdout.
 *
 * The result is what the caller asked for; it travels to stdout, never to the archive.
 */
export function printResult(text: string): void {
  getLogger().cprint("INFO", text)
}

/**
 * Reports a refusal: the gateway did not do what it was asked, and the line names the step.
 *
 * The message is the text that the reader sees (it carries the verdict on its first line),
 * the event names the step in the archive, and the cause travels as the error of the line.
 */
export function reportRefusal(
  message: string,
  event: string,
  cause?: Error,
  fields?: Record<string, unknown>,
): void {
  getLogger().error(message, cause === undefined ? { event, ...fields } : { event, err: cause, ...fields })
}

/**
 * Reports a warning: the gateway did what it was asked, but something is off.
 *
 * A warning says what continues anyway - the reader sees the message, the archive keeps the
 * step and the cause.
 */
export function reportWarning(
  message: string,
  event: string,
  cause?: Error,
  fields?: Record<string, unknown>,
): void {
  getLogger().warn(message, cause === undefined ? { event, ...fields } : { event, err: cause, ...fields })
}

/**
 * Reports a note of the run: the gateway did what it was asked, and the note says more.
 *
 * A note travels to the error output, because the stdout of the command belongs to the
 * command it wraps. The archive keeps the note as an ordinary line.
 */
export function reportNote(message: string, event: string, fields?: Record<string, unknown>): void {
  getLogger().info(message, { event, ...fields })
}

/** Reports a low-noise diagnostic line kept out of WARN/ERROR severity buckets. */
export function reportDebug(message: string, event: string, fields?: Record<string, unknown>): void {
  getLogger().debug(message, { event, ...fields })
}

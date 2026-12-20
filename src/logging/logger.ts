import { createLogger, type Logger, type LoggerOptions } from "@cmoniq/cmoniq-logging"

/** The name of the program in the family of the logs. */
const PROGRAM_NAME = "squirrelevant"

/** The file of the helpers that write the lines of the gateway (`reportNote`, `reportRefusal`). */
const OUTPUT_HELPERS = new URL("./output.js", import.meta.url).href

let current: Logger | undefined

/**
 * The logger of a run of the gateway.
 *
 * The console shows the message of a line as it was given (`consolePrefix: false`): the refusal
 * texts carry their own verdict on the first line, and the archive keeps the level and the fields.
 *
 * The helpers of `output.ts` write the lines of the gateway: they are skipped as the caller, so
 * the caller column names the code that called them, not the helper.
 */
export function createSquirrelevantLogger(options: LoggerOptions = {}): Logger {
  return createLogger({
    name: PROGRAM_NAME,
    consolePrefix: false,
    callerSkipPaths: [OUTPUT_HELPERS],
    ...options,
  })
}

/** The logger of the running program; the run creates it when it writes its first line. */
export function getLogger(): Logger {
  current ??= createSquirrelevantLogger()
  return current
}

/**
 * Puts another logger in the place of the running one.
 *
 * A test uses it to give the run an archive of its own: the real archive of the machine is
 * never written by a test.
 */
export function setLogger(logger: Logger): void {
  current = logger
}

/** Closes the logger of the run; the archive of the run is complete afterwards. */
export function closeLogger(exitCode?: number): void {
  current?.close(exitCode)
  current = undefined
}

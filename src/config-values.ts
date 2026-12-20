/**
 * The values of a configuration, as a refusal shows them.
 *
 * The helpers are a module of their own, so that the reading of the configuration and the
 * reading of its knobs show a wrong value in the same way.
 */

/** Tells whether a value is an object that carries named fields. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * The value of a field, as a refusal shows it.
 *
 * The value is quoted, so that a typo is visible, and it is cut short, so that a long value
 * does not fill the line of the refusal.
 */
export function showValue(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value)
  return text.length > 80 ? `${text.slice(0, 80)}…` : text
}

/** The outcome of reading one field of a configuration. */
export type FieldResult<T> = { ok: true; value: T } | { ok: false; reason: string }

/**
 * Reads a field that carries a yes or a no.
 *
 * A field that is not there stays undefined: the caller decides what stands in its place.
 */
export function readBoolean(
  raw: Record<string, unknown>,
  prefix: string,
  name: string,
): FieldResult<boolean | undefined> {
  const value = raw[name]
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== "boolean") {
    return { ok: false, reason: `the field ${prefix}.${name} must be true or false, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value }
}

/**
 * Reads a field that carries a number.
 *
 * The rule says what a number has to be, so that the refusal names the values that are wrong
 * and not only the field that carries them.
 */
export function readNumber(
  raw: Record<string, unknown>,
  prefix: string,
  name: string,
  rule: string,
  holds: (value: number) => boolean,
): FieldResult<number | undefined> {
  const value = raw[name]
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== "number" || !Number.isFinite(value) || !holds(value)) {
    return { ok: false, reason: `the field ${prefix}.${name} must be ${rule}, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value }
}

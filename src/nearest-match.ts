/**
 * The candidates that a mistyped word most likely meant.
 *
 * A refusal names the nearest matches, so that the reader corrects a typing error without
 * looking for the right spelling elsewhere.
 */

/** The candidates nearest to the input, the nearest first, at most as many as the limit. */
export function findNearestMatches(input: string, candidates: readonly string[], limit: number): string[] {
  return candidates
    .map((candidate) => ({ candidate, distance: measureEditDistance(input, candidate) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map((match) => match.candidate)
}

/** The number of letters to add, remove or replace to turn one word into the other. */
export function measureEditDistance(a: string, b: string): number {
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0]!
    dp[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j]!
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j]!, dp[j - 1]!)
      prev = temp
    }
  }
  return dp[b.length]!
}

/**
 * The public surface of squirrelevant.
 *
 * The gateway is used through the command line and through the service; the modules behind
 * it are named here so that a caller can hold the gateway of its own.
 */

export { applyContextControl } from "./context.js"
export type { ContextControlOptions } from "./context.js"
export {
  MARK_PREFIX,
  isTerraformKind,
  parseContextMark,
  resolveContextMarks,
  terraformLines,
} from "./marks.js"
export type {
  ContextMark,
  ContextMarks,
  ContextSection,
  LandmarkMark,
  SectionEndMark,
  SectionStartMark,
} from "./marks.js"
export {
  AREA_RULES,
  RIZZSTRUCTIONS_TERRAFORM_KIND,
  SECTION_RULES,
  areaRuleOf,
  holdsCondition,
  sectionRuleOf,
} from "./rules.js"
export type { AreaRule, LandmarkCondition, RuleLandmark, SectionRule } from "./rules.js"
export { areaNote, cutContext, sectionNote } from "./cut.js"
export type { CutInput, CutNote, CutResult, CutUnit, RecoveredCut } from "./cut.js"
export { DEFAULT_CACHE_KNOBS, readCacheConfig, resolveCacheKnobs } from "./cache-config.js"
export type { CacheConfig, CacheConfigResult, CacheKnobs, CachePolicy } from "./cache-config.js"
export {
  DEFAULT_AGED_ASSISTANT_MIN_AGE_TURNS,
  DEFAULT_AGED_ASSISTANT_MIN_BYTES,
  DEFAULT_AGED_ASSISTANT_PREVIEW_CHARS,
  DEFAULT_DEEP_BULKY_MIN_AGE_TURNS,
  DEFAULT_DEEP_BULKY_MIN_BYTES,
  DEFAULT_DEEP_STANDALONE_CONFIG,
  DEFAULT_ESTIMATED_BYTES_PER_TOKEN,
  mergeDeepStandalone,
  readPressureConfig,
  resolvePressureThresholds,
} from "./pressure-config.js"
export type {
  AgedAssistantMessagesConfig,
  DeepStandaloneConfig,
  PressureConfig,
  PressureThresholds,
} from "./pressure-config.js"
export { ASSISTANT_RECALL_PREFIX, agedAssistantCuts, assistantRecallId } from "./assistant-cuts.js"
export type { AgedAssistantInput, AssistantTextSpan } from "./assistant-cuts.js"
export {
  DEFAULT_COMPACTION_CONFIG,
  DEFAULT_MAX_PRESERVED_RECALL_IDS,
  readCompactionConfig,
} from "./compaction-config.js"
export type { CompactionConfig, CompactionConfigResult } from "./compaction-config.js"
export { DEFAULT_STANDALONE_CONFIG, readStandaloneConfig } from "./standalone-config.js"
export type {
  BulkyToolOutputsConfig,
  DuplicateFileReadsConfig,
  StandaloneConfig,
  StandaloneConfigResult,
} from "./standalone-config.js"
export { standaloneCuts } from "./standalone.js"
export type { StandaloneInput, ToolResultSpan } from "./standalone.js"
export { CacheEpochs, DEFAULT_MAX_TRACKED_SESSIONS, DEFAULT_SESSION_IDLE_MS } from "./epoch.js"
export type {
  CacheEpochsOptions,
  CompactionAdvisory,
  EpochCandidate,
  EpochDecider,
  EpochDecision,
  EpochInput,
  FlushReason,
  SessionEpochSnapshot,
  SessionRecallRecord,
} from "./epoch.js"
export { controlCall } from "./controlled-call.js"
export type { ControlledCall, ControlInput } from "./controlled-call.js"
export { RecallStore } from "./recall-store.js"
export type { StoredCut } from "./recall-store.js"
export {
  asksForUsage,
  findLevel,
  levelUsage,
  resolveLevel,
  unknownFlagOf,
  unknownWordRefusal,
  valuesOf,
} from "./cli-levels.js"
export type { LevelNode, ResolvedLevel } from "./cli-levels.js"
export {
  CHAT_COMPLETIONS_PATH,
  ConfigHolder,
  DEFAULT_CONFIG_PATH,
  DEFAULT_RETENTION_SECONDS,
  DEFAULT_STORE_PATH,
  DEFAULT_TIMEOUT_SECONDS,
  MESSAGES_PATH,
  PROTOCOL_PATHS,
  isProtocolPath,
  loadConfig,
  parseConfig,
} from "./config.js"
export type { ConfigResult, ProtocolPath, SquirrelevantConfig } from "./config.js"
export { answerHeaders, callNextHop, dispatcherFor, headersForNextHop, NextHopPool } from "./next-hop.js"
export type { NextHopCall, NextHopResult } from "./next-hop.js"
export { CALL_FIELDS, HEALTH_PATH, MAX_BODY_BYTES, RECALL_PATH, SquirrelevantServer } from "./server.js"
export type { ServerDependencies } from "./server.js"
export { clearRuntimeToggleCache, isSquirrelevantRuntimeEnabled } from "./runtime-toggle.js"
export { SESSIONS_PATH, handleSessionsRequest, selectActiveRecalls } from "./session-api.js"
export type {
  ActiveRecallPointer,
  SessionApiDependencies,
  SessionStatusPayload,
} from "./session-api.js"
export {
  CLAUDE_SESSION_HEADER,
  SESSION_HEADER,
  callerSessionScopeOf,
  fallbackSessionKey,
  headerSessionOf,
  resolveSessionKey,
} from "./session-key.js"
export {
  DEFAULT_HOOK_TIMEOUT_MS,
  SQUIRRELEVANT_TOOL_ORDER,
  buildCompactionAdvisoryMessage,
  buildCompactionRecallDirective,
  createSquirrelevantTool,
  resolveGatewayUrl,
} from "./ide-hook.js"
export type { SquirrelevantToolOptions } from "./ide-hook.js"
export { EMPTY_TOKEN_USAGE, createUsageTap, extractUsageFromPayload } from "./usage-tap.js"
export type { TokenUsage, UsageTap } from "./usage-tap.js"
export {
  DEFAULT_USAGE_REPORT_TIMEOUT_MS,
  EMPTY_SESSION_USAGE,
  extractRequestModel,
  hasObservedTokens,
  inferProviderLabel,
  reportSessionUsageToQuotapus,
  resolveQuotapusUsageTarget,
} from "./session-usage.js"
export type {
  QuotapusUsageTarget,
  SessionModelUsage,
  SessionUsageReportPayload,
  SessionUsageSummary,
} from "./session-usage.js"
export { VERSION } from "./version.js"

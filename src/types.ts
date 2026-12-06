/**
 * Core type definitions for dsh-objective-router (Phase 1 pure logic engine).
 */

export type WorkBuddyRegion = 'global' | 'cn';

export type WorkBuddyProviderId = 'workbuddy-global' | 'workbuddy';

export const REGION_TO_PROVIDER: Record<WorkBuddyRegion, WorkBuddyProviderId> = {
  global: 'workbuddy-global',
  cn: 'workbuddy',
};

export const PROVIDER_TO_REGION: Record<WorkBuddyProviderId, WorkBuddyRegion> = {
  'workbuddy-global': 'global',
  workbuddy: 'cn',
};

export function regionToProvider(region: WorkBuddyRegion): WorkBuddyProviderId {
  return REGION_TO_PROVIDER[region];
}

export function providerToRegion(provider: string): WorkBuddyRegion | undefined {
  if (provider === 'workbuddy-global') return 'global';
  if (provider === 'workbuddy') return 'cn';
  return undefined;
}

export type ReasoningEffortId = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type RouterTier = 'L1' | 'L2' | 'L3';

/**
 * Mutually exclusive token accounting fields (mirrors DSH TokenUsage).
 * `inputTokens` is uncached input tokens only; never double-add `totalTokens`.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

/**
 * Sums strictly mutually exclusive token fields.
 * Only falls back to `totalTokens` when every component field is zero or absent.
 */
export function computeEffectiveTokens(usage?: TokenUsage): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.inputTokens ?? 0);
  const output = Math.max(0, usage.outputTokens ?? 0);
  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens ?? 0);
  const reasoning = Math.max(0, usage.reasoningTokens ?? 0);
  const componentSum = input + output + cacheRead + cacheWrite + reasoning;
  if (componentSum > 0) {
    return componentSum;
  }
  return Math.max(0, usage.totalTokens ?? 0);
}

/**
 * Sums only non-cache-read incremental tokens (`input + output + cacheWrite + reasoning`).
 * Used by anti-thrash token bloat checks so long-session prompt cache hits do not false-trigger.
 */
export function computeNonCacheReadTokens(usage?: TokenUsage): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.inputTokens ?? 0);
  const output = Math.max(0, usage.outputTokens ?? 0);
  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens ?? 0);
  const reasoning = Math.max(0, usage.reasoningTokens ?? 0);
  const nonCacheSum = input + output + cacheWrite + reasoning;
  if (nonCacheSum > 0 || cacheRead > 0) {
    return nonCacheSum;
  }
  return Math.max(0, usage.totalTokens ?? 0);
}

/**
 * Computes weighted billable tokens for in-flight credit estimation, weighting
 * `cacheReadTokens` at `cacheReadWeight` (default `0.02`).
 */
export function computeBillableInFlightTokens(
  usage?: TokenUsage,
  cacheReadWeight = 0.02,
): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.inputTokens ?? 0);
  const output = Math.max(0, usage.outputTokens ?? 0);
  const cacheRead = Math.max(0, usage.cacheReadTokens ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWriteTokens ?? 0);
  const reasoning = Math.max(0, usage.reasoningTokens ?? 0);
  const nonCacheSum = input + output + cacheWrite + reasoning;
  if (nonCacheSum > 0 || cacheRead > 0) {
    return nonCacheSum + cacheRead * Math.max(0, cacheReadWeight);
  }
  return Math.max(0, usage.totalTokens ?? 0);
}

export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: ReasoningEffortId;
  /**
   * WorkBuddy billing multiplier from `lastCatalog` (0 = x0.00 free).
   * Omit or set undefined for non-WorkBuddy or unknown-multiplier providers.
   */
  creditMultiplier?: number;
}

export interface TierRouteConfig {
  tier: RouterTier;
  primary: ModelSelection;
  /** Cross-region or secondary fallback selections ordered by preference. */
  fallbacks: ModelSelection[];
}

export interface RoutingTiersConfig {
  L1: TierRouteConfig;
  L2: TierRouteConfig;
  L3?: TierRouteConfig;
}

/* -------------------------------------------------------------------------- */
/* Anti-Thrash Objective Detector Types                                       */
/* -------------------------------------------------------------------------- */

export type MessageSourceKind =
  | 'user'
  | 'dsh-ops:step-tail'
  | 'runtime-context'
  | 'model-selection'
  | (string & {});

export interface UserMessageEvent {
  sourceKind: MessageSourceKind;
  nowMs?: number;
}

export interface ToolEventInput {
  toolName: string;
  /** Raw JSON string or parsed arguments object. */
  arguments?: unknown;
  /** True when `exec.parent === undefined`; false for PTC sub-calls. */
  isTopLevel: boolean;
  isError: boolean;
  errorCode?: string;
  errorMessage?: string;
  /** Optional command output or summary for verification-pass detection. */
  outputText?: string;
}

export interface StepEndEvent {
  assistantText: string;
  tools?: ToolEventInput[];
  usage?: TokenUsage;
  nowMs?: number;
}

export type DetectorPresetName = 'conservative' | 'balanced' | 'sensitive';

export interface DetectorConfig {
  preset: DetectorPresetName;

  // 1. Sliding-window 2-gram Jaccard semantic repetition
  jaccardWindowSize: number;
  jaccardThreshold: number;
  minTextLengthForJaccard: number;
  weightSemanticRepetition: number;

  // 2. Read-only spin & single-tool micro-step penalty
  readOnlyStreakThreshold: number;
  weightReadOnlySpin: number;
  weightSingleToolMicroStep: number;

  // 2b. GUI / Computer-Use spin & vision mismatch
  guiToolPattern: RegExp | string;
  guiSpinThreshold: number;
  weightGuiSpin: number;
  weightVisionMismatch: number;

  // 3. Consecutive tool errors & duplicate tool/args signature
  toolErrorStreakThreshold: number;
  weightConsecutiveToolErrors: number;
  weightDuplicateToolCall: number;
  toolSignatureWindowSize: number;

  // 4. Turn duration, step cap, and no-write token bloat
  maxTurnDurationMs: number;
  weightTurnDurationExceeded: number;
  maxStepsWithoutWrite: number;
  weightStepCapExceeded: number;
  maxNoWriteTokens: number;
  weightTokenBloat: number;

  // 5. Positive decay & tier hysteresis thresholds
  decayOnEffectiveWrite: number;
  decayOnVerificationPass: number;
  escalateToL2Score: number;
  escalateToL3Score: number;
  enableL3: boolean;

  // Configurable classification patterns (no hardcoded single tool name)
  writeToolPattern: RegExp | string;
  writeToolExcludePattern?: RegExp | string;
  verificationCommandPattern: RegExp | string;
}

export interface SessionDetectorSnapshot {
  sessionId: string;
  currentTier: RouterTier;
  hysteresisLocked: boolean;
  thrashScore: number;
  turnIndex: number;
  turnStartedAtMs: number;
  lastStepAtMs: number;
  topLevelSteps: number;
  subCallCount: number;
  consecutiveReadOnlySteps: number;
  consecutiveGuiSteps: number;
  consecutiveToolErrorSteps: number;
  effectiveWriteCount: number;
  verificationPassCount: number;
  totalNoWriteTokens: number;
  stepsSinceLastWrite: number;
  tokensSinceLastWrite: number;
  lastEffectiveWriteAtMs: number;
  recentAssistantTexts: string[];
  recentToolSignatures: string[];
}

export interface DetectorDecision {
  action: 'stay' | 'escalate';
  fromTier: RouterTier;
  toTier: RouterTier;
  score: number;
  reasons: string[];
  snapshot: SessionDetectorSnapshot;
}

/* -------------------------------------------------------------------------- */
/* Four-Account Cascading Quota Ledger Types                                  */
/* -------------------------------------------------------------------------- */

export interface AccountDailyLedger {
  region: WorkBuddyRegion;
  accountId: string;
  accountName: string;
  /** 0 or undefined = unlimited; < 0 = disabled today; > 0 = daily credit cap. */
  dailyLimit: number;
  confirmedSpent: number;
  estimatedInFlight: number;
  lastKnownBalance?: number;
  lastReconciledAtMs?: number;
  dayKey: string;
}

export interface PoolAccountSnapshot {
  accountId: string;
  accountName: string;
  /** Whether the account is checked into `memberAccountIds` in WorkBuddy. */
  inPool: boolean;
  /** Whether WorkBuddy's `.workbuddy-pool.<region>.json` marks this account excluded/cooldown. */
  inCooldown?: boolean;
  cooldownReason?: string;
  /** Optional real-time credit balance if already cached/available. */
  balance?: number;
}

export interface RegionPoolSnapshot {
  activeAccountId?: string;
  accounts: PoolAccountSnapshot[];
}

export type PoolSnapshot = Partial<Record<WorkBuddyRegion, RegionPoolSnapshot>>;

export interface SuspendAccountIntent {
  action: 'suspend_from_pool';
  region: WorkBuddyRegion;
  accountId: string;
  accountName: string;
  reason: string;
}

export interface RestoreAccountIntent {
  action: 'restore_to_pool';
  region: WorkBuddyRegion;
  accountId: string;
  accountName: string;
  reason: string;
}

export type QuotaRouteAction =
  | 'allow'
  | 'rotate_same_region'
  | 'switch_region'
  | 'downgrade_to_free';

export interface QuotaRouteDecision {
  action: QuotaRouteAction;
  selection: ModelSelection;
  targetRegion?: WorkBuddyRegion;
  fromRegion?: WorkBuddyRegion;
  targetAccountId?: string;
  targetAccountName?: string;
  /** Primary capped account ID to remove from `memberAccountIds` when rotating/switching. */
  suspendAccountId?: string;
  /** Full list of accounts newly suspended from `memberAccountIds` during this decision. */
  suspendActions: SuspendAccountIntent[];
  /** Any natural-day rollover restore intents triggered before/during this check. */
  rolloverRestoreIntents: RestoreAccountIntent[];
  reason: string;
  dayKey: string;
}

export interface QuotaLedgerConfig {
  /** Fallback estimated credits per 1k weighted tokens when `creditMultiplier === 1`. */
  inFlightCreditsPer1kTokens: number;
  /** Weight applied to `cacheReadTokens` during in-flight estimation (default 0.02). */
  cacheReadWeight?: number;
  /** Default x0.00 free fallback model when all paid accounts are exhausted. */
  freeFallback?: ModelSelection;
}

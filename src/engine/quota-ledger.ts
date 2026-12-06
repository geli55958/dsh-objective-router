import {
  computeBillableInFlightTokens,
  providerToRegion,
  type AccountDailyLedger,
  type ModelSelection,
  type PoolAccountSnapshot,
  type PoolSnapshot,
  type QuotaLedgerConfig,
  type QuotaRouteDecision,
  type RestoreAccountIntent,
  type RoutingTiersConfig,
  type SuspendAccountIntent,
  type TokenUsage,
  type WorkBuddyRegion,
} from '../types.js';

export const DEFAULT_ROUTING_TIERS: RoutingTiersConfig = {
  L1: {
    tier: 'L1',
    primary: {
      provider: 'workbuddy',
      model: 'hy4flash-free',
      reasoningEffort: 'off',
      creditMultiplier: 0,
    },
    fallbacks: [
      {
        provider: 'workbuddy-global',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: 'off',
        creditMultiplier: 0,
      },
    ],
  },
  L2: {
    tier: 'L2',
    primary: {
      provider: 'workbuddy',
      model: 'deepseek-v4.1-pro',
      reasoningEffort: 'high',
      creditMultiplier: 2,
    },
    fallbacks: [
      {
        provider: 'workbuddy-global',
        model: 'deepseek-v4.1-pro',
        reasoningEffort: 'high',
        creditMultiplier: 2,
      },
    ],
  },
  L3: {
    tier: 'L3',
    primary: {
      provider: 'workbuddy',
      model: 'deepseek-v4.1-pro',
      reasoningEffort: 'max',
      creditMultiplier: 2,
    },
    fallbacks: [
      {
        provider: 'workbuddy-global',
        model: 'deepseek-v4.1-pro',
        reasoningEffort: 'max',
        creditMultiplier: 2,
      },
    ],
  },
};

export interface PersistedQuotaLedgerState {
  version: 1;
  currentDayKey: string;
  accounts: AccountDailyLedger[];
  suspendedByRouter: Record<WorkBuddyRegion, string[]>;
}

export const DEFAULT_QUOTA_LEDGER_CONFIG: QuotaLedgerConfig = {
  inFlightCreditsPer1kTokens: 0.01,
  cacheReadWeight: 0.02,
};

function roundCredits(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Formats a timestamp in the host's local timezone as `YYYY-MM-DD`.
 */
export function formatLocalDayKey(nowMs: number): string {
  const date = new Date(nowMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function makeAccountKey(region: WorkBuddyRegion, accountId: string): string {
  return `${region}:${accountId}`;
}

interface RegionEvaluation {
  region: WorkBuddyRegion;
  activeAccount?: PoolAccountSnapshot;
  eligibleAccounts: PoolAccountSnapshot[];
  cappedInPoolAccounts: PoolAccountSnapshot[];
}

export class QuotaLedger {
  private readonly config: QuotaLedgerConfig;
  private readonly accounts = new Map<string, AccountDailyLedger>();
  private readonly suspendedByRouter: Record<WorkBuddyRegion, Set<string>> = {
    global: new Set<string>(),
    cn: new Set<string>(),
  };
  private currentDayKey: string;

  constructor(config: Partial<QuotaLedgerConfig> = {}, initialNowMs = Date.now()) {
    this.config = {
      ...DEFAULT_QUOTA_LEDGER_CONFIG,
      ...config,
    };
    this.currentDayKey = formatLocalDayKey(initialNowMs);
  }

  getCurrentDayKey(): string {
    return this.currentDayKey;
  }

  getSuspendedAccountIds(region: WorkBuddyRegion): string[] {
    return [...this.suspendedByRouter[region]];
  }

  getAccountLedger(region: WorkBuddyRegion, accountId: string): AccountDailyLedger | undefined {
    const entry = this.accounts.get(makeAccountKey(region, accountId));
    return entry ? { ...entry } : undefined;
  }

  getAllLedgers(): AccountDailyLedger[] {
    return [...this.accounts.values()].map((entry) => ({ ...entry }));
  }

  private ensureEntry(
    region: WorkBuddyRegion,
    accountId: string,
    accountName?: string,
  ): AccountDailyLedger {
    const key = makeAccountKey(region, accountId);
    let entry = this.accounts.get(key);
    if (!entry) {
      entry = {
        region,
        accountId,
        accountName: accountName ?? accountId,
        dailyLimit: 0,
        confirmedSpent: 0,
        estimatedInFlight: 0,
        dayKey: this.currentDayKey,
      };
      this.accounts.set(key, entry);
    } else if (accountName && accountName !== entry.accountName) {
      entry.accountName = accountName;
    }
    return entry;
  }

  getEffectiveSpent(region: WorkBuddyRegion, accountId: string): number {
    const entry = this.accounts.get(makeAccountKey(region, accountId));
    if (!entry) return 0;
    return roundCredits(entry.confirmedSpent + entry.estimatedInFlight);
  }

  clearSuspended(region: WorkBuddyRegion, accountId: string): void {
    this.suspendedByRouter[region].delete(accountId);
  }

  isAccountCapped(
    region: WorkBuddyRegion,
    accountId: string,
    options: { confirmedOnly?: boolean } = {},
  ): boolean {
    const entry = this.accounts.get(makeAccountKey(region, accountId));
    if (!entry) return false;
    if (entry.dailyLimit < 0) return true; // Disabled today
    if (entry.dailyLimit === 0) return false; // Unlimited
    const spent = options.confirmedOnly
      ? roundCredits(entry.confirmedSpent)
      : this.getEffectiveSpent(region, accountId);
    return spent >= entry.dailyLimit;
  }

  /**
   * Checks for local natural-day rollover (`YYYY-MM-DD`).
   * Resets daily spent/in-flight counters across all accounts and emits batch
   * restore intents ONLY for accounts in `suspendedByRouter` (never touching
   * accounts the user manually left unchecked).
   */
  checkDayRollover(nowMs = Date.now()): RestoreAccountIntent[] {
    const nextDayKey = formatLocalDayKey(nowMs);
    if (nextDayKey === this.currentDayKey) {
      return [];
    }

    const prevDayKey = this.currentDayKey;
    this.currentDayKey = nextDayKey;

    for (const entry of this.accounts.values()) {
      entry.confirmedSpent = 0;
      entry.estimatedInFlight = 0;
      entry.dayKey = nextDayKey;
    }

    const restoreIntents: RestoreAccountIntent[] = [];
    for (const region of ['global', 'cn'] as const) {
      for (const accountId of this.suspendedByRouter[region]) {
        const entry = this.accounts.get(makeAccountKey(region, accountId));
        restoreIntents.push({
          action: 'restore_to_pool',
          region,
          accountId,
          accountName: entry?.accountName ?? accountId,
          reason: `跨自然日清零（${prevDayKey} -> ${nextDayKey}），自动恢复路由临时移出的账号入池`,
        });
      }
      this.suspendedByRouter[region].clear();
    }

    return restoreIntents;
  }

  /**
   * Hot-updates an account's daily credit limit (`0` = unlimited, `< 0` = disabled today).
   * If raising the limit puts a router-suspended account back below cap, immediately
   * generates a `restore_to_pool` intent.
   */
  updateAccountLimit(
    region: WorkBuddyRegion,
    accountId: string,
    dailyLimit: number,
    options: { accountName?: string; nowMs?: number } = {},
  ): {
    ledger: AccountDailyLedger;
    restoreIntents: RestoreAccountIntent[];
    rolloverRestoreIntents: RestoreAccountIntent[];
  } {
    const rolloverRestoreIntents = this.checkDayRollover(options.nowMs ?? Date.now());
    const entry = this.ensureEntry(region, accountId, options.accountName);
    entry.dailyLimit = dailyLimit;

    const restoreIntents: RestoreAccountIntent[] = [];
    if (this.suspendedByRouter[region].has(accountId) && !this.isAccountCapped(region, accountId)) {
      this.suspendedByRouter[region].delete(accountId);
      restoreIntents.push({
        action: 'restore_to_pool',
        region,
        accountId,
        accountName: entry.accountName,
        reason: `账号 ${entry.accountName} 每日上限热调高至 ${dailyLimit}（当前已用 ${this.getEffectiveSpent(region, accountId)}），自动生成恢复入池意图`,
      });
    }

    return {
      ledger: { ...entry },
      restoreIntents,
      rolloverRestoreIntents,
    };
  }

  /**
   * Reconciles a real upstream balance reading:
   * - Accumulates only net balance drops (`max(0, prevBalance - currentBalance)`),
   *   ignoring balance increases caused by daily check-in or credit redemption.
   * - Clears `estimatedInFlight` back to 0.
   * - If the account was in `suspendedByRouter` and real calibrated spend is now
   *   below `dailyLimit`, immediately removes it from `suspendedByRouter` and emits
   *   a `restore_to_pool` intent.
   */
  reconcileBalance(
    region: WorkBuddyRegion,
    accountId: string,
    accountName: string,
    currentBalance: number,
    nowMs = Date.now(),
  ): {
    ledger: AccountDailyLedger;
    netDelta: number;
    restoreIntents: RestoreAccountIntent[];
    rolloverRestoreIntents: RestoreAccountIntent[];
  } {
    const rolloverRestoreIntents = this.checkDayRollover(nowMs);
    const entry = this.ensureEntry(region, accountId, accountName);

    let netDelta = 0;
    if (entry.lastKnownBalance !== undefined) {
      netDelta = Math.max(0, roundCredits(entry.lastKnownBalance - currentBalance));
      entry.confirmedSpent = roundCredits(entry.confirmedSpent + netDelta);
    }

    entry.lastKnownBalance = currentBalance;
    entry.estimatedInFlight = 0;
    entry.lastReconciledAtMs = nowMs;

    const restoreIntents: RestoreAccountIntent[] = [];
    if (this.suspendedByRouter[region].has(accountId) && !this.isAccountCapped(region, accountId)) {
      this.suspendedByRouter[region].delete(accountId);
      restoreIntents.push({
        action: 'restore_to_pool',
        region,
        accountId,
        accountName: entry.accountName,
        reason: `真实余额校准后，账号 ${entry.accountName} 今日消耗 (${entry.confirmedSpent}) 低于上限 (${entry.dailyLimit || '∞'})，自动恢复入池`,
      });
    }

    return {
      ledger: { ...entry },
      netDelta,
      restoreIntents,
      rolloverRestoreIntents,
    };
  }

  /**
   * Estimates credit spend during the polling gap using cache-read-weighted billable tokens.
   * Zero-multiplier (`creditMultiplier === 0`) requests always record 0, and each step's
   * estimate is capped at `Math.max(0.5, creditMultiplier * 5)` to prevent runaway spikes.
   */
  recordInFlightUsage(
    region: WorkBuddyRegion,
    accountId: string,
    usage: TokenUsage | undefined,
    creditMultiplier: number,
    nowMs = Date.now(),
    accountName?: string,
  ): {
    addedCredits: number;
    ledger: AccountDailyLedger;
    rolloverRestoreIntents: RestoreAccountIntent[];
  } {
    const rolloverRestoreIntents = this.checkDayRollover(nowMs);
    const entry = this.ensureEntry(region, accountId, accountName);

    if (creditMultiplier <= 0) {
      return {
        addedCredits: 0,
        ledger: { ...entry },
        rolloverRestoreIntents,
      };
    }

    const billableTokens = computeBillableInFlightTokens(usage, this.config.cacheReadWeight ?? 0.02);
    const rawCredits =
      (billableTokens / 1000) * this.config.inFlightCreditsPer1kTokens * creditMultiplier;
    const maxStepCredits = Math.max(0.5, creditMultiplier * 5);
    const addedCredits = roundCredits(Math.min(rawCredits, maxStepCredits));
    entry.estimatedInFlight = roundCredits(entry.estimatedInFlight + addedCredits);

    return {
      addedCredits,
      ledger: { ...entry },
      rolloverRestoreIntents,
    };
  }

  private evaluateRegion(
    region: WorkBuddyRegion,
    poolSnapshot: PoolSnapshot,
    options: { confirmedOnly?: boolean } = {},
  ): RegionEvaluation {
    const regionSnap = poolSnapshot[region];
    const accounts = regionSnap?.accounts ?? [];
    const activeAccount = regionSnap?.activeAccountId
      ? accounts.find((a) => a.accountId === regionSnap.activeAccountId)
      : undefined;

    const eligibleAccounts: PoolAccountSnapshot[] = [];
    const cappedInPoolAccounts: PoolAccountSnapshot[] = [];

    for (const account of accounts) {
      if (!account.inPool) continue;
      if (this.isAccountCapped(region, account.accountId, options)) {
        cappedInPoolAccounts.push(account);
        continue;
      }
      if (account.inCooldown) continue;
      eligibleAccounts.push(account);
    }

    return {
      region,
      activeAccount,
      eligibleAccounts,
      cappedInPoolAccounts,
    };
  }

  private suspendCappedInRegion(
    region: WorkBuddyRegion,
    cappedAccounts: PoolAccountSnapshot[],
    options: { dryRun?: boolean; confirmedOnly?: boolean } = {},
  ): SuspendAccountIntent[] {
    const actions: SuspendAccountIntent[] = [];
    for (const acc of cappedAccounts) {
      if (!options.dryRun) {
        this.suspendedByRouter[region].add(acc.accountId);
      }
      const entry = this.ensureEntry(region, acc.accountId, acc.accountName);
      const spent = options.confirmedOnly
        ? roundCredits(entry.confirmedSpent)
        : this.getEffectiveSpent(region, acc.accountId);
      const reason =
        entry.dailyLimit < 0
          ? `账号 ${acc.accountName} 今日已设为禁用，临时移出 ${region} 账号池`
          : `账号 ${acc.accountName} 今日消耗 (${spent}) 已达上限 (${entry.dailyLimit})，临时移出 ${region} 账号池`;
      actions.push({
        action: 'suspend_from_pool',
        region,
        accountId: acc.accountId,
        accountName: acc.accountName,
        reason,
      });
    }
    return actions;
  }

  /**
   * Resolves the effective route selection across regions and accounts:
   * 1. Free (`creditMultiplier === 0`) models pass through immediately.
   * 2. Same-region active account under limit -> allow.
   * 3. Same-region active account capped/cooled, another eligible account exists in pool -> rotate_same_region + suspend capped account.
   * 4. Same-region pool exhausted -> cascade to next fallback region in `fallbackChain` -> switch_region (also suspending pre-capped accounts in target region if another account is usable).
   * 5. All paid regions exhausted -> downgrade_to_free (`x0.00` free L1).
   */
  resolveRouteWithQuota(
    preferredSelection: ModelSelection,
    fallbackChain: ModelSelection[],
    poolSnapshot: PoolSnapshot,
    options: {
      nowMs?: number;
      freeFallback?: ModelSelection;
      confirmedOnly?: boolean;
      dryRun?: boolean;
    } = {},
  ): QuotaRouteDecision {
    const nowMs = options.nowMs ?? Date.now();
    const rolloverRestoreIntents = options.dryRun ? [] : this.checkDayRollover(nowMs);

    if (preferredSelection.creditMultiplier === 0) {
      return {
        action: 'allow',
        selection: preferredSelection,
        targetRegion: providerToRegion(preferredSelection.provider),
        suspendActions: [],
        rolloverRestoreIntents,
        reason: '目标模型为 x0.00 免费模型，直接放行',
        dayKey: this.currentDayKey,
      };
    }

    const preferredRegion = providerToRegion(preferredSelection.provider);
    if (!preferredRegion) {
      return {
        action: 'allow',
        selection: preferredSelection,
        suspendActions: [],
        rolloverRestoreIntents,
        reason: `目标 provider (${preferredSelection.provider}) 非 WorkBuddy 区域，直接放行`,
        dayKey: this.currentDayKey,
      };
    }

    const capOpts = { confirmedOnly: options.confirmedOnly };
    const primaryEval = this.evaluateRegion(preferredRegion, poolSnapshot, capOpts);
    const active = primaryEval.activeAccount;
    const activeEligible =
      active !== undefined &&
      active.inPool &&
      !active.inCooldown &&
      !this.isAccountCapped(preferredRegion, active.accountId, capOpts);

    if (activeEligible && active) {
      return {
        action: 'allow',
        selection: preferredSelection,
        targetRegion: preferredRegion,
        targetAccountId: active.accountId,
        targetAccountName: active.accountName,
        suspendActions: [],
        rolloverRestoreIntents,
        reason: `${preferredRegion} 活跃账号 ${active.accountName} 额度充足，直接放行`,
        dayKey: this.currentDayKey,
      };
    }

    // Same-region rotation when another eligible in-pool account remains
    if (primaryEval.eligibleAccounts.length > 0) {
      const nextAccount =
        primaryEval.eligibleAccounts.find((a) => a.accountId !== active?.accountId) ??
        primaryEval.eligibleAccounts[0];
      const suspendActions = this.suspendCappedInRegion(
        preferredRegion,
        primaryEval.cappedInPoolAccounts,
        { dryRun: options.dryRun, confirmedOnly: options.confirmedOnly },
      );
      const primarySuspended =
        active && suspendActions.some((s) => s.accountId === active.accountId)
          ? active.accountId
          : suspendActions[0]?.accountId;

      return {
        action: 'rotate_same_region',
        selection: preferredSelection,
        targetRegion: preferredRegion,
        targetAccountId: nextAccount.accountId,
        targetAccountName: nextAccount.accountName,
        suspendAccountId: primarySuspended,
        suspendActions,
        rolloverRestoreIntents,
        reason: `${preferredRegion} 原账号已触顶或冷却，临时移出并切至同区账号 ${nextAccount.accountName}`,
        dayKey: this.currentDayKey,
      };
    }

    // Current region has zero eligible accounts: walk fallbackChain in order
    const exhaustedRegions: WorkBuddyRegion[] = [preferredRegion];
    for (const candidate of fallbackChain) {
      if (candidate.creditMultiplier === 0) {
        return {
          action: 'downgrade_to_free',
          selection: candidate,
          fromRegion: preferredRegion,
          targetRegion: providerToRegion(candidate.provider),
          suspendActions: [],
          rolloverRestoreIntents,
          reason: `${exhaustedRegions.join('、')} 全部可用账号今日额度均已触顶或冷却，强制降级至 x0.00 免费模型 ${candidate.provider}/${candidate.model}`,
          dayKey: this.currentDayKey,
        };
      }

      const fbRegion = providerToRegion(candidate.provider);
      if (!fbRegion) {
        return {
          action: 'switch_region',
          selection: candidate,
          fromRegion: preferredRegion,
          suspendActions: [],
          rolloverRestoreIntents,
          reason: `${exhaustedRegions.join('、')} 可用账号均已触顶或冷却，切至备用 provider ${candidate.provider}/${candidate.model}`,
          dayKey: this.currentDayKey,
        };
      }

      const fbEval = this.evaluateRegion(fbRegion, poolSnapshot, capOpts);
      if (fbEval.eligibleAccounts.length > 0) {
        const fbActiveEligible =
          fbEval.activeAccount &&
          fbEval.eligibleAccounts.some((a) => a.accountId === fbEval.activeAccount!.accountId)
            ? fbEval.activeAccount
            : fbEval.eligibleAccounts[0];

        // If target region has pre-capped in-pool accounts alongside eligible ones, suspend them too
        const suspendActions = this.suspendCappedInRegion(fbRegion, fbEval.cappedInPoolAccounts, {
          dryRun: options.dryRun,
          confirmedOnly: options.confirmedOnly,
        });
        const primarySuspended = suspendActions[0]?.accountId;

        return {
          action: 'switch_region',
          selection: candidate,
          fromRegion: preferredRegion,
          targetRegion: fbRegion,
          targetAccountId: fbActiveEligible.accountId,
          targetAccountName: fbActiveEligible.accountName,
          suspendAccountId: primarySuspended,
          suspendActions,
          rolloverRestoreIntents,
          reason: `${preferredRegion} 全部入池账号已触顶或冷却，自动跨区切换至 ${fbRegion}（账号 ${fbActiveEligible.accountName}）`,
          dayKey: this.currentDayKey,
        };
      }

      if (!exhaustedRegions.includes(fbRegion)) {
        exhaustedRegions.push(fbRegion);
      }
    }

    const freeFallback = options.freeFallback ?? this.config.freeFallback;
    if (!freeFallback) {
      throw new Error(
        `No eligible paid accounts remain in ${preferredRegion} or fallbackChain, and no freeFallback was configured`,
      );
    }

    return {
      action: 'downgrade_to_free',
      selection: freeFallback,
      fromRegion: preferredRegion,
      targetRegion: providerToRegion(freeFallback.provider),
      suspendActions: [],
      rolloverRestoreIntents,
      reason: `国际版与国内版所有可用账号今日额度均已触顶，已强制降级回 x0.00 免费模型（${freeFallback.provider}/${freeFallback.model}）`,
      dayKey: this.currentDayKey,
    };
  }

  /** Resets one account's daily spend counters and returns restore intent if router-suspended. */
  resetAccountUsage(
    region: WorkBuddyRegion,
    accountId: string,
    nowMs = Date.now(),
  ): {
    ledger: AccountDailyLedger;
    restoreIntents: RestoreAccountIntent[];
    rolloverRestoreIntents: RestoreAccountIntent[];
  } {
    const rolloverRestoreIntents = this.checkDayRollover(nowMs);
    const entry = this.ensureEntry(region, accountId);
    entry.confirmedSpent = 0;
    entry.estimatedInFlight = 0;

    const restoreIntents: RestoreAccountIntent[] = [];
    if (this.suspendedByRouter[region].has(accountId) && !this.isAccountCapped(region, accountId)) {
      this.suspendedByRouter[region].delete(accountId);
      restoreIntents.push({
        action: 'restore_to_pool',
        region,
        accountId,
        accountName: entry.accountName,
        reason: `手动清零账号 ${entry.accountName} 今日消耗统计，自动生成恢复入池意图`,
      });
    }

    return {
      ledger: { ...entry },
      restoreIntents,
      rolloverRestoreIntents,
    };
  }

  exportState(): PersistedQuotaLedgerState {
    return {
      version: 1,
      currentDayKey: this.currentDayKey,
      accounts: this.getAllLedgers(),
      suspendedByRouter: {
        global: [...this.suspendedByRouter.global],
        cn: [...this.suspendedByRouter.cn],
      },
    };
  }

  importState(snapshot: PersistedQuotaLedgerState, nowMs = Date.now()): RestoreAccountIntent[] {
    if (!snapshot || snapshot.version !== 1) return [];
    this.accounts.clear();
    this.suspendedByRouter.global.clear();
    this.suspendedByRouter.cn.clear();
    this.currentDayKey = snapshot.currentDayKey || formatLocalDayKey(nowMs);

    for (const acc of snapshot.accounts ?? []) {
      const region: WorkBuddyRegion = acc.region === 'global' ? 'global' : 'cn';
      this.accounts.set(makeAccountKey(region, acc.accountId), {
        region,
        accountId: acc.accountId,
        accountName: acc.accountName ?? acc.accountId,
        dailyLimit: Number.isFinite(acc.dailyLimit) ? acc.dailyLimit : 0,
        confirmedSpent: Number.isFinite(acc.confirmedSpent) ? Math.max(0, acc.confirmedSpent) : 0,
        estimatedInFlight: Number.isFinite(acc.estimatedInFlight)
          ? Math.max(0, acc.estimatedInFlight)
          : 0,
        ...(acc.lastKnownBalance !== undefined ? { lastKnownBalance: acc.lastKnownBalance } : {}),
        ...(acc.lastReconciledAtMs !== undefined
          ? { lastReconciledAtMs: acc.lastReconciledAtMs }
          : {}),
        dayKey: acc.dayKey || this.currentDayKey,
      });
    }

    for (const region of ['global', 'cn'] as const) {
      for (const id of snapshot.suspendedByRouter?.[region] ?? []) {
        this.suspendedByRouter[region].add(id);
      }
    }

    return this.checkDayRollover(nowMs);
  }
}

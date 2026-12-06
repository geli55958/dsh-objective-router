import { type AccountDailyLedger, type ModelSelection, type PoolSnapshot, type QuotaLedgerConfig, type QuotaRouteDecision, type RestoreAccountIntent, type RoutingTiersConfig, type TokenUsage, type WorkBuddyRegion } from '../types.js';
export declare const DEFAULT_ROUTING_TIERS: RoutingTiersConfig;
export interface PersistedQuotaLedgerState {
    version: 1;
    currentDayKey: string;
    accounts: AccountDailyLedger[];
    suspendedByRouter: Record<WorkBuddyRegion, string[]>;
}
export declare const DEFAULT_QUOTA_LEDGER_CONFIG: QuotaLedgerConfig;
/**
 * Formats a timestamp in the host's local timezone as `YYYY-MM-DD`.
 */
export declare function formatLocalDayKey(nowMs: number): string;
export declare class QuotaLedger {
    private readonly config;
    private readonly accounts;
    private readonly suspendedByRouter;
    private currentDayKey;
    constructor(config?: Partial<QuotaLedgerConfig>, initialNowMs?: number);
    getCurrentDayKey(): string;
    getSuspendedAccountIds(region: WorkBuddyRegion): string[];
    getAccountLedger(region: WorkBuddyRegion, accountId: string): AccountDailyLedger | undefined;
    getAllLedgers(): AccountDailyLedger[];
    private ensureEntry;
    getEffectiveSpent(region: WorkBuddyRegion, accountId: string): number;
    clearSuspended(region: WorkBuddyRegion, accountId: string): void;
    isAccountCapped(region: WorkBuddyRegion, accountId: string, options?: {
        confirmedOnly?: boolean;
    }): boolean;
    /**
     * Checks for local natural-day rollover (`YYYY-MM-DD`).
     * Resets daily spent/in-flight counters across all accounts and emits batch
     * restore intents ONLY for accounts in `suspendedByRouter` (never touching
     * accounts the user manually left unchecked).
     */
    checkDayRollover(nowMs?: number): RestoreAccountIntent[];
    /**
     * Hot-updates an account's daily credit limit (`0` = unlimited, `< 0` = disabled today).
     * If raising the limit puts a router-suspended account back below cap, immediately
     * generates a `restore_to_pool` intent.
     */
    updateAccountLimit(region: WorkBuddyRegion, accountId: string, dailyLimit: number, options?: {
        accountName?: string;
        nowMs?: number;
    }): {
        ledger: AccountDailyLedger;
        restoreIntents: RestoreAccountIntent[];
        rolloverRestoreIntents: RestoreAccountIntent[];
    };
    /**
     * Reconciles a real upstream balance reading:
     * - Accumulates only net balance drops (`max(0, prevBalance - currentBalance)`),
     *   ignoring balance increases caused by daily check-in or credit redemption.
     * - Clears `estimatedInFlight` back to 0.
     * - If the account was in `suspendedByRouter` and real calibrated spend is now
     *   below `dailyLimit`, immediately removes it from `suspendedByRouter` and emits
     *   a `restore_to_pool` intent.
     */
    reconcileBalance(region: WorkBuddyRegion, accountId: string, accountName: string, currentBalance: number, nowMs?: number): {
        ledger: AccountDailyLedger;
        netDelta: number;
        restoreIntents: RestoreAccountIntent[];
        rolloverRestoreIntents: RestoreAccountIntent[];
    };
    /**
     * Estimates credit spend during the polling gap using cache-read-weighted billable tokens.
     * Zero-multiplier (`creditMultiplier === 0`) requests always record 0, and each step's
     * estimate is capped at `Math.max(0.5, creditMultiplier * 5)` to prevent runaway spikes.
     */
    recordInFlightUsage(region: WorkBuddyRegion, accountId: string, usage: TokenUsage | undefined, creditMultiplier: number, nowMs?: number, accountName?: string): {
        addedCredits: number;
        ledger: AccountDailyLedger;
        rolloverRestoreIntents: RestoreAccountIntent[];
    };
    private evaluateRegion;
    private suspendCappedInRegion;
    /**
     * Resolves the effective route selection across regions and accounts:
     * 1. Free (`creditMultiplier === 0`) models pass through immediately.
     * 2. Same-region active account under limit -> allow.
     * 3. Same-region active account capped/cooled, another eligible account exists in pool -> rotate_same_region + suspend capped account.
     * 4. Same-region pool exhausted -> cascade to next fallback region in `fallbackChain` -> switch_region (also suspending pre-capped accounts in target region if another account is usable).
     * 5. All paid regions exhausted -> downgrade_to_free (`x0.00` free L1).
     */
    resolveRouteWithQuota(preferredSelection: ModelSelection, fallbackChain: ModelSelection[], poolSnapshot: PoolSnapshot, options?: {
        nowMs?: number;
        freeFallback?: ModelSelection;
        confirmedOnly?: boolean;
        dryRun?: boolean;
    }): QuotaRouteDecision;
    /** Resets one account's daily spend counters and returns restore intent if router-suspended. */
    resetAccountUsage(region: WorkBuddyRegion, accountId: string, nowMs?: number): {
        ledger: AccountDailyLedger;
        restoreIntents: RestoreAccountIntent[];
        rolloverRestoreIntents: RestoreAccountIntent[];
    };
    exportState(): PersistedQuotaLedgerState;
    importState(snapshot: PersistedQuotaLedgerState, nowMs?: number): RestoreAccountIntent[];
}

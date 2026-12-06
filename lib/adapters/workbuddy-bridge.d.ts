import type { QuotaLedger } from '../engine/quota-ledger.js';
import { type PoolSnapshot, type RestoreAccountIntent, type WorkBuddyProviderId, type WorkBuddyRegion } from '../types.js';
export declare const WORKBUDDY_SETTINGS_NS = "dsh-connect-workbuddy";
export declare const DEFAULT_CREDITS_NORMAL_TTL_MS = 180000;
export declare const DEFAULT_CREDITS_FORCE_MIN_INTERVAL_MS = 30000;
export declare const DEFAULT_CREDITS_CALIBRATION_MIN_INTERVAL_MS = 15000;
export interface SettingsDescriptorLike {
    ns: string;
    revision: number;
    value: Record<string, unknown>;
}
export interface SettingsServiceLike {
    describe(options?: unknown): SettingsDescriptorLike[];
    update(ns: string, patch: Record<string, unknown>, expectedRevision?: number): Promise<void>;
}
export interface PoolProbeEntry {
    outcome: string;
    atMs: number;
    retryAtMs?: number;
    source?: string;
    modelId?: string;
    accountName?: string;
    message?: string;
}
export interface WorkBuddyAccountCreditRow {
    id: string;
    accountName: string;
    selected?: boolean;
    credits?: number;
    expiringSoon?: number;
    nearestExpiryMs?: number;
    excludedBy?: string;
}
export interface WorkBuddyFastUsageResponse {
    accountId?: string;
    accountName?: string;
    accounts?: Array<{
        id: string;
        accountName?: string;
        selected?: boolean;
    }>;
    enabledModelIds?: string[];
}
export interface WorkBuddyRegionSettings {
    enabled?: boolean;
    lastCatalog?: Array<{
        id: string;
        name?: string;
        creditMultiplier?: number;
        [key: string]: unknown;
    }>;
    enabledModelIds?: string[];
    pool?: {
        enabled?: boolean;
        memberAccountIds?: string[];
        orderAccountIds?: string[];
        [key: string]: unknown;
    };
    [key: string]: unknown;
}
export interface WorkBuddySettingsSnapshot {
    revision: number;
    accounts: Partial<Record<WorkBuddyRegion, string>>;
    regions: Partial<Record<WorkBuddyRegion, WorkBuddyRegionSettings>> & Record<string, unknown>;
    catalogMultipliers: Record<WorkBuddyProviderId, Record<string, number>>;
}
export interface PoolMutationResult {
    applied: boolean;
    skipped?: boolean;
    blockedEmptyPool?: boolean;
    memberAccountIds?: string[];
    error?: string;
}
export interface RefreshCreditsResult {
    refreshed: boolean;
    fromCache: boolean;
    throttled?: boolean;
    accounts: WorkBuddyAccountCreditRow[];
    restoreIntents: RestoreAccountIntent[];
    rolloverRestoreIntents: RestoreAccountIntent[];
    error?: string;
}
export type FetchLike = (url: string, init?: {
    method?: string;
    signal?: AbortSignal;
}) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
}>;
export interface WorkBuddyBridgeOptions {
    dshHomeDir?: string;
    getSettings: () => SettingsServiceLike | undefined;
    getOrigin: () => string | undefined;
    getAutoRotatePool?: () => boolean;
    fetchImpl?: FetchLike;
    normalTtlMs?: number;
    forceMinIntervalMs?: number;
    logger?: {
        warn?: (msg: string, ...args: unknown[]) => void;
        debug?: (msg: string, ...args: unknown[]) => void;
    };
}
/**
 * Unwraps Schemastery `{ get(): T }` volatile references recursively into plain JSON-shaped data.
 */
export declare function unwrapVolatileDeep<T>(value: T): T;
export declare class WorkBuddyBridge {
    private readonly dshHomeDir;
    private readonly getSettings;
    private readonly getOrigin;
    private readonly getAutoRotatePool;
    private readonly fetchImpl;
    private readonly normalTtlMs;
    private readonly forceMinIntervalMs;
    private readonly logger?;
    private readonly creditsCache;
    private readonly inFlightCredits;
    private readonly lastFastUsage;
    private lastKnownMultipliers;
    constructor(options: WorkBuddyBridgeOptions);
    getCachedCredits(region: WorkBuddyRegion): WorkBuddyAccountCreditRow[];
    getLastCreditsFetchedAt(region: WorkBuddyRegion): number | undefined;
    /**
     * Reads `dsh-connect-workbuddy` volatile settings without touching upstream or vault files.
     */
    readWorkBuddySettings(): WorkBuddySettingsSnapshot | undefined;
    getCatalogMultipliers(): Record<WorkBuddyProviderId, Record<string, number>>;
    resolveModelMultiplier(provider: string, modelId: string): number | undefined;
    /**
     * Reads `.workbuddy-pool.<region>.json` read-only. Returns `{}` if absent.
     */
    readPoolProbes(region: WorkBuddyRegion): Promise<Record<string, PoolProbeEntry>>;
    /**
     * Calls WorkBuddy's zero-upstream loopback endpoint `usage?region=...&detail=fast`.
     */
    fetchFastUsage(region: WorkBuddyRegion): Promise<WorkBuddyFastUsageResponse | undefined>;
    /**
     * Builds a unified `PoolSnapshot` across `cn` & `global` without hitting upstream APIs.
     */
    getPoolSnapshot(ledger?: QuotaLedger, nowMs?: number, options?: {
        queryFastUsage?: boolean;
    }): Promise<PoolSnapshot>;
    /**
     * Rate-limited loopback call to `/plugins/dsh-connect-workbuddy/account-credits`.
     * Enforces normal TTL (>= 180s) and forced debounce (>= 30s default, or `minIntervalMs`
     * when pre-action calibration requests e.g. 15s), deduplicates concurrent calls,
     * and feeds real balances into `QuotaLedger.reconcileBalance()`.
     */
    refreshAccountCredits(region: WorkBuddyRegion, ledger: QuotaLedger, options?: {
        force?: boolean;
        minIntervalMs?: number;
        nowMs?: number;
    }): Promise<RefreshCreditsResult>;
    private executeCreditsFetch;
    /**
     * Temporarily removes a capped account from `regions.<region>.pool.memberAccountIds`.
     * Per LOCAL_SPEC.md §2.4, refuses the mutation if it would empty `memberAccountIds`
     * (since an empty pool silently falls back to `accounts.<region>`).
     */
    suspendAccount(region: WorkBuddyRegion, accountId: string): Promise<PoolMutationResult>;
    /**
     * Restores an account back into `regions.<region>.pool.memberAccountIds`.
     * Manual UI/command calls can pass `{ force: true }` to restore even if `autoRotatePool` is off.
     */
    restoreAccount(region: WorkBuddyRegion, accountId: string, options?: {
        force?: boolean;
    }): Promise<PoolMutationResult>;
    private mutateRegionPoolMembers;
}

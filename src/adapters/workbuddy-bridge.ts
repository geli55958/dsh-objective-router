import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { QuotaLedger } from '../engine/quota-ledger.js';
import {
  regionToProvider,
  type PoolAccountSnapshot,
  type PoolSnapshot,
  type RegionPoolSnapshot,
  type RestoreAccountIntent,
  type WorkBuddyProviderId,
  type WorkBuddyRegion,
} from '../types.js';
import { resolveDshHomeDir } from './ledger-store.js';

export const WORKBUDDY_SETTINGS_NS = 'dsh-connect-workbuddy';
export const DEFAULT_CREDITS_NORMAL_TTL_MS = 180_000;
export const DEFAULT_CREDITS_FORCE_MIN_INTERVAL_MS = 30_000;
export const DEFAULT_CREDITS_CALIBRATION_MIN_INTERVAL_MS = 15_000;
const LOOPBACK_TIMEOUT_MS = 2_500;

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

export type FetchLike = (
  url: string,
  init?: { method?: string; signal?: AbortSignal },
) => Promise<{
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
export function unwrapVolatileDeep<T>(value: T): T {
  if (
    value !== null &&
    typeof value === 'object' &&
    'get' in value &&
    typeof (value as { get?: unknown }).get === 'function'
  ) {
    return unwrapVolatileDeep((value as { get: () => T }).get());
  }
  if (Array.isArray(value)) {
    return value.map((item) => unwrapVolatileDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = unwrapVolatileDeep(v);
    }
    return out as T;
  }
  return value;
}

function isRevisionConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: string }).name ?? '';
  const message = (error as { message?: string }).message ?? '';
  return (
    name.includes('SettingsConflict') ||
    /conflict|revision/i.test(message)
  );
}

interface CreditsCacheEntry {
  fetchedAtMs: number;
  accounts: WorkBuddyAccountCreditRow[];
}

export class WorkBuddyBridge {
  private readonly dshHomeDir: string;
  private readonly getSettings: () => SettingsServiceLike | undefined;
  private readonly getOrigin: () => string | undefined;
  private readonly getAutoRotatePool: () => boolean;
  private readonly fetchImpl: FetchLike;
  private readonly normalTtlMs: number;
  private readonly forceMinIntervalMs: number;
  private readonly logger?: WorkBuddyBridgeOptions['logger'];

  private readonly creditsCache: Partial<Record<WorkBuddyRegion, CreditsCacheEntry>> = {};
  private readonly inFlightCredits: Partial<Record<WorkBuddyRegion, Promise<RefreshCreditsResult>>> =
    {};
  private readonly lastFastUsage: Partial<Record<WorkBuddyRegion, WorkBuddyFastUsageResponse>> = {};
  private lastKnownMultipliers: Record<WorkBuddyProviderId, Record<string, number>> = {
    workbuddy: {},
    'workbuddy-global': {},
  };

  constructor(options: WorkBuddyBridgeOptions) {
    this.dshHomeDir = options.dshHomeDir ?? resolveDshHomeDir();
    this.getSettings = options.getSettings;
    this.getOrigin = options.getOrigin;
    this.getAutoRotatePool = options.getAutoRotatePool ?? (() => true);
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.normalTtlMs = Math.max(180_000, options.normalTtlMs ?? DEFAULT_CREDITS_NORMAL_TTL_MS);
    this.forceMinIntervalMs = Math.max(
      30_000,
      options.forceMinIntervalMs ?? DEFAULT_CREDITS_FORCE_MIN_INTERVAL_MS,
    );
    this.logger = options.logger;
  }

  getCachedCredits(region: WorkBuddyRegion): WorkBuddyAccountCreditRow[] {
    return this.creditsCache[region]?.accounts ?? [];
  }

  getLastCreditsFetchedAt(region: WorkBuddyRegion): number | undefined {
    return this.creditsCache[region]?.fetchedAtMs;
  }

  /**
   * Reads `dsh-connect-workbuddy` volatile settings without touching upstream or vault files.
   */
  readWorkBuddySettings(): WorkBuddySettingsSnapshot | undefined {
    const settings = this.getSettings();
    if (!settings) return undefined;

    let row: SettingsDescriptorLike | undefined;
    try {
      row = settings.describe().find((item) => item.ns === WORKBUDDY_SETTINGS_NS);
    } catch (error) {
      this.logger?.warn?.('dsh-objective-router: describe() failed for WorkBuddy', error);
      return undefined;
    }
    if (!row) return undefined;

    const value = unwrapVolatileDeep(row.value ?? {}) as Record<string, unknown>;
    const accounts = unwrapVolatileDeep((value.accounts ?? {}) as Record<string, string>);
    const regions = unwrapVolatileDeep(
      (value.regions ?? {}) as Record<string, WorkBuddyRegionSettings>,
    );

    const catalogMultipliers: Record<WorkBuddyProviderId, Record<string, number>> = {
      workbuddy: {},
      'workbuddy-global': {},
    };

    for (const region of ['cn', 'global'] as const) {
      const provider = regionToProvider(region);
      const regionObj = regions[region];
      const catalog = Array.isArray(regionObj?.lastCatalog) ? regionObj.lastCatalog : [];
      for (const model of catalog) {
        if (model && typeof model.id === 'string' && typeof model.creditMultiplier === 'number') {
          catalogMultipliers[provider][model.id] = model.creditMultiplier;
        }
      }
    }

    // Legacy pre-region-split fallback for CN
    if (Array.isArray(value.lastCatalog)) {
      for (const model of value.lastCatalog as Array<{ id?: string; creditMultiplier?: number }>) {
        if (
          model &&
          typeof model.id === 'string' &&
          typeof model.creditMultiplier === 'number' &&
          catalogMultipliers.workbuddy[model.id] === undefined
        ) {
          catalogMultipliers.workbuddy[model.id] = model.creditMultiplier;
        }
      }
    }

    this.lastKnownMultipliers = catalogMultipliers;

    return {
      revision: row.revision,
      accounts,
      regions,
      catalogMultipliers,
    };
  }

  getCatalogMultipliers(): Record<WorkBuddyProviderId, Record<string, number>> {
    const snap = this.readWorkBuddySettings();
    return snap ? snap.catalogMultipliers : this.lastKnownMultipliers;
  }

  resolveModelMultiplier(provider: string, modelId: string): number | undefined {
    if (provider !== 'workbuddy' && provider !== 'workbuddy-global') return undefined;
    const multipliers = this.getCatalogMultipliers();
    return multipliers[provider]?.[modelId];
  }

  /**
   * Reads `.workbuddy-pool.<region>.json` read-only. Returns `{}` if absent.
   */
  async readPoolProbes(region: WorkBuddyRegion): Promise<Record<string, PoolProbeEntry>> {
    const filePath = join(this.dshHomeDir, `.workbuddy-pool.${region}.json`);
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as { probes?: Record<string, PoolProbeEntry> };
      return parsed && typeof parsed.probes === 'object' && parsed.probes !== null
        ? parsed.probes
        : {};
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger?.debug?.(`dsh-objective-router: failed to read pool probe ${region}`, error);
      }
      return {};
    }
  }

  /**
   * Calls WorkBuddy's zero-upstream loopback endpoint `usage?region=...&detail=fast`.
   */
  async fetchFastUsage(region: WorkBuddyRegion): Promise<WorkBuddyFastUsageResponse | undefined> {
    const origin = this.getOrigin();
    if (!origin || typeof this.fetchImpl !== 'function') return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOOPBACK_TIMEOUT_MS);
    timer.unref?.();
    try {
      const url = `${origin}/plugins/dsh-connect-workbuddy/usage?region=${region}&detail=fast`;
      const res = await this.fetchImpl(url, { method: 'GET', signal: controller.signal });
      if (!res.ok) return undefined;
      const body = (await res.json()) as WorkBuddyFastUsageResponse;
      if (body && typeof body === 'object') {
        this.lastFastUsage[region] = body;
        return body;
      }
      return undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Builds a unified `PoolSnapshot` across `cn` & `global` without hitting upstream APIs.
   */
  async getPoolSnapshot(
    ledger?: QuotaLedger,
    nowMs = Date.now(),
    options: { queryFastUsage?: boolean } = {},
  ): Promise<PoolSnapshot> {
    const settingsSnap = this.readWorkBuddySettings();
    if (!settingsSnap) return {};

    const snapshot: PoolSnapshot = {};
    for (const region of ['cn', 'global'] as const) {
      const regionCfg = settingsSnap.regions[region];
      const poolCfg = regionCfg?.pool;
      const memberIds = Array.isArray(poolCfg?.memberAccountIds)
        ? poolCfg.memberAccountIds.filter((id): id is string => typeof id === 'string')
        : [];
      const memberSet = new Set(memberIds);

      const [probes, fastUsage] = await Promise.all([
        this.readPoolProbes(region),
        options.queryFastUsage !== false ? this.fetchFastUsage(region) : Promise.resolve(this.lastFastUsage[region]),
      ]);

      const cachedCredits = this.creditsCache[region]?.accounts ?? [];
      const accountMap = new Map<string, PoolAccountSnapshot>();

      const ensureAcc = (accountId: string, accountName?: string): PoolAccountSnapshot => {
        let acc = accountMap.get(accountId);
        if (!acc) {
          acc = {
            accountId,
            accountName: accountName && accountName.length > 0 ? accountName : accountId,
            inPool: memberSet.has(accountId),
          };
          accountMap.set(accountId, acc);
        } else if (accountName && accountName.length > 0 && acc.accountName === acc.accountId) {
          acc.accountName = accountName;
        }
        return acc;
      };

      for (const row of fastUsage?.accounts ?? []) {
        if (typeof row.id === 'string') {
          ensureAcc(row.id, row.accountName);
        }
      }

      for (const row of cachedCredits) {
        const acc = ensureAcc(row.id, row.accountName);
        if (typeof row.credits === 'number') {
          acc.balance = row.credits;
        }
        if (row.excludedBy) {
          acc.inCooldown = true;
          acc.cooldownReason = row.excludedBy;
        }
      }

      for (const [accId, probe] of Object.entries(probes)) {
        const acc = ensureAcc(accId, probe.accountName);
        const activeCooldown =
          probe.outcome !== 'ok' &&
          (probe.retryAtMs === undefined || probe.retryAtMs > nowMs);
        if (activeCooldown) {
          acc.inCooldown = true;
          acc.cooldownReason = probe.outcome;
        }
      }

      for (const accId of memberIds) {
        const ledgerEntry = ledger?.getAccountLedger(region, accId);
        ensureAcc(accId, ledgerEntry?.accountName);
      }

      if (ledger) {
        for (const entry of ledger.getAllLedgers()) {
          if (entry.region === region) {
            const acc = ensureAcc(entry.accountId, entry.accountName);
            if (acc.balance === undefined && entry.lastKnownBalance !== undefined) {
              acc.balance = entry.lastKnownBalance;
            }
          }
        }
      }

      const activeFromFast =
        fastUsage?.accountId && accountMap.has(fastUsage.accountId)
          ? fastUsage.accountId
          : undefined;
      const activeFromFastList = fastUsage?.accounts?.find((a) => a.selected)?.id;
      const activeFromSettings =
        typeof settingsSnap.accounts[region] === 'string' && settingsSnap.accounts[region]!.length > 0
          ? settingsSnap.accounts[region]
          : undefined;
      const activeAccountId = activeFromFast ?? activeFromFastList ?? activeFromSettings;

      const regionSnapshot: RegionPoolSnapshot = {
        ...(activeAccountId ? { activeAccountId } : {}),
        accounts: [...accountMap.values()],
      };
      snapshot[region] = regionSnapshot;
    }

    return snapshot;
  }

  /**
   * Rate-limited loopback call to `/plugins/dsh-connect-workbuddy/account-credits`.
   * Enforces normal TTL (>= 180s) and forced debounce (>= 30s default, or `minIntervalMs`
   * when pre-action calibration requests e.g. 15s), deduplicates concurrent calls,
   * and feeds real balances into `QuotaLedger.reconcileBalance()`.
   */
  async refreshAccountCredits(
    region: WorkBuddyRegion,
    ledger: QuotaLedger,
    options: { force?: boolean; minIntervalMs?: number; nowMs?: number } = {},
  ): Promise<RefreshCreditsResult> {
    const nowMs = options.nowMs ?? Date.now();
    const cached = this.creditsCache[region];
    const effectiveForceMin =
      options.minIntervalMs !== undefined
        ? Math.max(0, options.minIntervalMs)
        : this.forceMinIntervalMs;

    if (cached) {
      const elapsed = nowMs - cached.fetchedAtMs;
      if (!options.force && elapsed < this.normalTtlMs) {
        return {
          refreshed: false,
          fromCache: true,
          accounts: cached.accounts,
          restoreIntents: [],
          rolloverRestoreIntents: [],
        };
      }
      if (options.force && elapsed < effectiveForceMin) {
        return {
          refreshed: false,
          fromCache: true,
          throttled: true,
          accounts: cached.accounts,
          restoreIntents: [],
          rolloverRestoreIntents: [],
        };
      }
    }

    const existing = this.inFlightCredits[region];
    if (existing) return existing;

    const task = this.executeCreditsFetch(region, ledger, nowMs).finally(() => {
      if (this.inFlightCredits[region] === task) {
        delete this.inFlightCredits[region];
      }
    });
    this.inFlightCredits[region] = task;
    return task;
  }

  private async executeCreditsFetch(
    region: WorkBuddyRegion,
    ledger: QuotaLedger,
    nowMs: number,
  ): Promise<RefreshCreditsResult> {
    const origin = this.getOrigin();
    if (!origin || typeof this.fetchImpl !== 'function') {
      return {
        refreshed: false,
        fromCache: true,
        accounts: this.creditsCache[region]?.accounts ?? [],
        restoreIntents: [],
        rolloverRestoreIntents: [],
        error: 'webServer origin unavailable',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOOPBACK_TIMEOUT_MS);
    timer.unref?.();
    try {
      const url = `${origin}/plugins/dsh-connect-workbuddy/account-credits?region=${region}`;
      const res = await this.fetchImpl(url, { method: 'GET', signal: controller.signal });
      if (!res.ok) {
        return {
          refreshed: false,
          fromCache: true,
          accounts: this.creditsCache[region]?.accounts ?? [],
          restoreIntents: [],
          rolloverRestoreIntents: [],
          error: `HTTP ${res.status}`,
        };
      }

      const body = (await res.json()) as { accounts?: WorkBuddyAccountCreditRow[] };
      const accounts = Array.isArray(body?.accounts) ? body.accounts : [];
      this.creditsCache[region] = {
        fetchedAtMs: nowMs,
        accounts,
      };

      const restoreIntents: RestoreAccountIntent[] = [];
      const rolloverRestoreIntents: RestoreAccountIntent[] = [];
      for (const acc of accounts) {
        if (typeof acc.id === 'string' && typeof acc.credits === 'number' && Number.isFinite(acc.credits)) {
          const reconciled = ledger.reconcileBalance(
            region,
            acc.id,
            acc.accountName || acc.id,
            acc.credits,
            nowMs,
          );
          restoreIntents.push(...reconciled.restoreIntents);
          rolloverRestoreIntents.push(...reconciled.rolloverRestoreIntents);
        }
      }

      return {
        refreshed: true,
        fromCache: false,
        accounts,
        restoreIntents,
        rolloverRestoreIntents,
      };
    } catch (error) {
      return {
        refreshed: false,
        fromCache: true,
        accounts: this.creditsCache[region]?.accounts ?? [],
        restoreIntents: [],
        rolloverRestoreIntents: [],
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Temporarily removes a capped account from `regions.<region>.pool.memberAccountIds`.
   * Per LOCAL_SPEC.md §2.4, refuses the mutation if it would empty `memberAccountIds`
   * (since an empty pool silently falls back to `accounts.<region>`).
   */
  async suspendAccount(region: WorkBuddyRegion, accountId: string): Promise<PoolMutationResult> {
    if (!this.getAutoRotatePool()) {
      return { applied: false, skipped: true };
    }
    return this.mutateRegionPoolMembers(region, (currentMembers) => {
      if (!currentMembers.includes(accountId)) {
        return { nextMembers: currentMembers, changed: false };
      }
      const nextMembers = currentMembers.filter((id) => id !== accountId);
      if (nextMembers.length === 0) {
        return { nextMembers: currentMembers, changed: false, blockedEmptyPool: true };
      }
      return { nextMembers, changed: true };
    });
  }

  /**
   * Restores an account back into `regions.<region>.pool.memberAccountIds`.
   * Manual UI/command calls can pass `{ force: true }` to restore even if `autoRotatePool` is off.
   */
  async restoreAccount(
    region: WorkBuddyRegion,
    accountId: string,
    options: { force?: boolean } = {},
  ): Promise<PoolMutationResult> {
    if (!options.force && !this.getAutoRotatePool()) {
      return { applied: false, skipped: true };
    }
    return this.mutateRegionPoolMembers(region, (currentMembers) => {
      if (currentMembers.includes(accountId)) {
        return { nextMembers: currentMembers, changed: false };
      }
      return { nextMembers: [...currentMembers, accountId], changed: true };
    });
  }

  private async mutateRegionPoolMembers(
    region: WorkBuddyRegion,
    transform: (currentMembers: string[]) => {
      nextMembers: string[];
      changed: boolean;
      blockedEmptyPool?: boolean;
    },
  ): Promise<PoolMutationResult> {
    const settings = this.getSettings();
    if (!settings) {
      return { applied: false, error: 'settings service unavailable' };
    }

    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const snap = this.readWorkBuddySettings();
      if (!snap) {
        return { applied: false, error: 'dsh-connect-workbuddy settings not found' };
      }

      const regionObj = snap.regions[region] ?? {};
      const poolObj = regionObj.pool ?? {};
      const currentMembers = Array.isArray(poolObj.memberAccountIds)
        ? poolObj.memberAccountIds.filter((id): id is string => typeof id === 'string')
        : [];

      const { nextMembers, changed, blockedEmptyPool } = transform(currentMembers);
      if (blockedEmptyPool) {
        return { applied: false, blockedEmptyPool: true, memberAccountIds: currentMembers };
      }
      if (!changed) {
        return { applied: true, memberAccountIds: currentMembers };
      }

      const nextRegions = {
        ...snap.regions,
        [region]: {
          ...regionObj,
          pool: {
            ...poolObj,
            memberAccountIds: nextMembers,
          },
        },
      };

      try {
        await settings.update(WORKBUDDY_SETTINGS_NS, { regions: nextRegions }, snap.revision);
        return { applied: true, memberAccountIds: nextMembers };
      } catch (error) {
        if (isRevisionConflictError(error) && attempt < maxAttempts - 1) {
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        this.logger?.warn?.(
          `dsh-objective-router: failed to update WorkBuddy memberAccountIds (${region})`,
          error,
        );
        return { applied: false, error: message };
      }
    }

    return { applied: false, error: 'revision conflict retries exhausted' };
  }
}

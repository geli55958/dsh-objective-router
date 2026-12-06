import type { QuotaLedger } from '../engine/quota-ledger.js';
import type { RestoreAccountIntent } from '../types.js';
/**
 * Resolves DSH data root dynamically from `DSH_HOME` env or `~/.dsh`.
 * Never hardcodes OS username.
 */
export declare function resolveDshHomeDir(env?: Record<string, string | undefined>): string;
export declare class AtomicLedgerStore {
    readonly filePath: string;
    private writeChain;
    private debounceTimer;
    private disposed;
    constructor(filePath?: string);
    loadInto(ledger: QuotaLedger, nowMs?: number): Promise<RestoreAccountIntent[]>;
    scheduleSave(ledger: QuotaLedger, delayMs?: number): void;
    flush(ledger: QuotaLedger): Promise<void>;
    dispose(ledger: QuotaLedger): Promise<void>;
    private writeAtomic;
}

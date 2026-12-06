import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { PersistedQuotaLedgerState, QuotaLedger } from '../engine/quota-ledger.js';
import type { RestoreAccountIntent } from '../types.js';

/**
 * Resolves DSH data root dynamically from `DSH_HOME` env or `~/.dsh`.
 * Never hardcodes OS username.
 */
export function resolveDshHomeDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env.DSH_HOME?.trim();
  if (raw && raw.length > 0) {
    if (raw === '~') return homedir();
    if (raw.startsWith('~/') || raw.startsWith('~\\')) {
      return resolve(join(homedir(), raw.slice(2)));
    }
    return resolve(raw);
  }
  return join(homedir(), '.dsh');
}

export class AtomicLedgerStore {
  readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(filePath?: string) {
    this.filePath = filePath ?? join(resolveDshHomeDir(), 'objective-router-ledger.json');
  }

  async loadInto(ledger: QuotaLedger, nowMs = Date.now()): Promise<RestoreAccountIntent[]> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedQuotaLedgerState;
      return ledger.importState(parsed, nowMs);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return [];
      return [];
    }
  }

  scheduleSave(ledger: QuotaLedger, delayMs = 350): void {
    if (this.disposed) return;
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.flush(ledger);
    }, delayMs);
    this.debounceTimer.unref?.();
  }

  async flush(ledger: QuotaLedger): Promise<void> {
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    const payload = JSON.stringify(ledger.exportState(), null, 2);
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(() => this.writeAtomic(payload));
    await this.writeChain;
  }

  async dispose(ledger: QuotaLedger): Promise<void> {
    this.disposed = true;
    await this.flush(ledger);
  }

  private async writeAtomic(content: string): Promise<void> {
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
      await rename(tmpPath, this.filePath);
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined);
      throw error;
    }
  }
}

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
/**
 * Resolves DSH data root dynamically from `DSH_HOME` env or `~/.dsh`.
 * Never hardcodes OS username.
 */
export function resolveDshHomeDir(env = process.env) {
    const raw = env.DSH_HOME?.trim();
    if (raw && raw.length > 0) {
        if (raw === '~')
            return homedir();
        if (raw.startsWith('~/') || raw.startsWith('~\\')) {
            return resolve(join(homedir(), raw.slice(2)));
        }
        return resolve(raw);
    }
    return join(homedir(), '.dsh');
}
export class AtomicLedgerStore {
    filePath;
    writeChain = Promise.resolve();
    debounceTimer;
    disposed = false;
    constructor(filePath) {
        this.filePath = filePath ?? join(resolveDshHomeDir(), 'objective-router-ledger.json');
    }
    async loadInto(ledger, nowMs = Date.now()) {
        try {
            const raw = await readFile(this.filePath, 'utf8');
            const parsed = JSON.parse(raw);
            return ledger.importState(parsed, nowMs);
        }
        catch (error) {
            const code = error.code;
            if (code === 'ENOENT')
                return [];
            return [];
        }
    }
    scheduleSave(ledger, delayMs = 350) {
        if (this.disposed)
            return;
        if (this.debounceTimer !== undefined) {
            clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = undefined;
            void this.flush(ledger);
        }, delayMs);
        this.debounceTimer.unref?.();
    }
    async flush(ledger) {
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
    async dispose(ledger) {
        this.disposed = true;
        await this.flush(ledger);
    }
    async writeAtomic(content) {
        const dir = dirname(this.filePath);
        await mkdir(dir, { recursive: true });
        const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
        try {
            await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
            await rename(tmpPath, this.filePath);
        }
        catch (error) {
            await unlink(tmpPath).catch(() => undefined);
            throw error;
        }
    }
}
//# sourceMappingURL=ledger-store.js.map
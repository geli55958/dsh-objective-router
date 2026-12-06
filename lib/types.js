/**
 * Core type definitions for dsh-objective-router (Phase 1 pure logic engine).
 */
export const REGION_TO_PROVIDER = {
    global: 'workbuddy-global',
    cn: 'workbuddy',
};
export const PROVIDER_TO_REGION = {
    'workbuddy-global': 'global',
    workbuddy: 'cn',
};
export function regionToProvider(region) {
    return REGION_TO_PROVIDER[region];
}
export function providerToRegion(provider) {
    if (provider === 'workbuddy-global')
        return 'global';
    if (provider === 'workbuddy')
        return 'cn';
    return undefined;
}
/**
 * Sums strictly mutually exclusive token fields.
 * Only falls back to `totalTokens` when every component field is zero or absent.
 */
export function computeEffectiveTokens(usage) {
    if (!usage)
        return 0;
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
export function computeNonCacheReadTokens(usage) {
    if (!usage)
        return 0;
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
export function computeBillableInFlightTokens(usage, cacheReadWeight = 0.02) {
    if (!usage)
        return 0;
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
//# sourceMappingURL=types.js.map
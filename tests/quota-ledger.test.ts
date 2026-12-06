import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROUTING_TIERS,
  QuotaLedger,
  formatLocalDayKey,
  type ModelSelection,
  type PoolSnapshot,
} from '../src/index.js';

const GLOBAL_L2: ModelSelection = {
  provider: 'workbuddy-global',
  model: 'deepseek-v4.1-pro',
  reasoningEffort: 'high',
  creditMultiplier: 2,
};

const CN_L2: ModelSelection = {
  provider: 'workbuddy',
  model: 'deepseek-v4.1-pro',
  reasoningEffort: 'high',
  creditMultiplier: 2,
};

const FREE_L1: ModelSelection = {
  provider: 'workbuddy',
  model: 'hy4flash-free',
  reasoningEffort: 'off',
  creditMultiplier: 0,
};

function makeDayMs(year: number, month: number, day: number, hour = 12, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

describe('QuotaLedger four-account cascade & rollover suite', () => {
  it('1. 完整四号级联切换：global 号 1 -> global 号 2 -> cn 号 1 -> cn 号 2 -> 免费 L1 兜底', () => {
    const day1 = makeDayMs(2026, 12, 4, 14, 0);
    const ledger = new QuotaLedger({ freeFallback: FREE_L1 }, day1);

    // Configure per-account daily limits
    ledger.updateAccountLimit('global', 'g1', 20, { accountName: 'Global-1', nowMs: day1 });
    ledger.updateAccountLimit('global', 'g2', 30, { accountName: 'Global-2', nowMs: day1 });
    ledger.updateAccountLimit('cn', 'c1', 50, { accountName: 'CN-1', nowMs: day1 });
    ledger.updateAccountLimit('cn', 'c2', 40, { accountName: 'CN-2', nowMs: day1 });

    // Initialize starting balances
    ledger.reconcileBalance('global', 'g1', 'Global-1', 100, day1);
    ledger.reconcileBalance('global', 'g2', 'Global-2', 100, day1);
    ledger.reconcileBalance('cn', 'c1', 'CN-1', 200, day1);
    ledger.reconcileBalance('cn', 'c2', 'CN-2', 200, day1);

    const pool: PoolSnapshot = {
      global: {
        activeAccountId: 'g1',
        accounts: [
          { accountId: 'g1', accountName: 'Global-1', inPool: true },
          { accountId: 'g2', accountName: 'Global-2', inPool: true },
        ],
      },
      cn: {
        activeAccountId: 'c1',
        accounts: [
          { accountId: 'c1', accountName: 'CN-1', inPool: true },
          { accountId: 'c2', accountName: 'CN-2', inPool: true },
        ],
      },
    };

    const fallbackChain = [CN_L2, FREE_L1];

    // Step A: global g1 has 0/20 spent -> allow
    const dA = ledger.resolveRouteWithQuota(GLOBAL_L2, fallbackChain, pool, { nowMs: day1 + 1000 });
    assert.equal(dA.action, 'allow');
    assert.equal(dA.targetRegion, 'global');
    assert.equal(dA.targetAccountId, 'g1');

    // g1 spends 20 (100 -> 80) -> hits cap 20 -> rotate_same_region to g2 + suspend g1
    ledger.reconcileBalance('global', 'g1', 'Global-1', 80, day1 + 2000);
    const dB = ledger.resolveRouteWithQuota(GLOBAL_L2, fallbackChain, pool, { nowMs: day1 + 3000 });
    assert.equal(dB.action, 'rotate_same_region');
    assert.equal(dB.targetRegion, 'global');
    assert.equal(dB.targetAccountId, 'g2');
    assert.equal(dB.suspendAccountId, 'g1');
    assert.deepEqual(ledger.getSuspendedAccountIds('global'), ['g1']);

    // Adapter removes g1 from memberAccountIds & WorkBuddy shifts activeAccountId to g2
    pool.global!.accounts[0].inPool = false;
    pool.global!.activeAccountId = 'g2';

    // g2 spends 30 (100 -> 70) -> hits cap 30 -> global exhausted -> switch_region to cn c1
    ledger.reconcileBalance('global', 'g2', 'Global-2', 70, day1 + 4000);
    const dC = ledger.resolveRouteWithQuota(GLOBAL_L2, fallbackChain, pool, { nowMs: day1 + 5000 });
    assert.equal(dC.action, 'switch_region');
    assert.equal(dC.fromRegion, 'global');
    assert.equal(dC.targetRegion, 'cn');
    assert.equal(dC.selection.provider, 'workbuddy');
    assert.equal(dC.targetAccountId, 'c1');

    // c1 spends 50 (200 -> 150) -> hits cap 50 -> rotate_same_region in cn to c2 + suspend c1
    ledger.reconcileBalance('cn', 'c1', 'CN-1', 150, day1 + 6000);
    const dD = ledger.resolveRouteWithQuota(GLOBAL_L2, fallbackChain, pool, { nowMs: day1 + 7000 });
    assert.equal(dD.action, 'switch_region');
    assert.equal(dD.targetRegion, 'cn');
    assert.equal(dD.targetAccountId, 'c2');
    assert.equal(dD.suspendAccountId, 'c1');

    // Also verify direct CN_L2 call when c1 is active triggers rotate_same_region
    // (Reset c1 inPool=true to inspect rotate_same_region directly)
    const dDDirect = ledger.resolveRouteWithQuota(CN_L2, [FREE_L1], pool, { nowMs: day1 + 7500 });
    assert.equal(dDDirect.action, 'rotate_same_region');
    assert.equal(dDDirect.targetRegion, 'cn');
    assert.equal(dDDirect.targetAccountId, 'c2');
    assert.equal(dDDirect.suspendAccountId, 'c1');

    // Adapter removes c1 from memberAccountIds & WorkBuddy shifts activeAccountId to c2
    pool.cn!.accounts[0].inPool = false;
    pool.cn!.activeAccountId = 'c2';

    // c2 spends 40 (200 -> 160) -> all 4 accounts capped -> downgrade_to_free
    ledger.reconcileBalance('cn', 'c2', 'CN-2', 160, day1 + 8000);
    const dE = ledger.resolveRouteWithQuota(GLOBAL_L2, fallbackChain, pool, { nowMs: day1 + 9000 });
    assert.equal(dE.action, 'downgrade_to_free');
    assert.equal(dE.selection.provider, 'workbuddy');
    assert.equal(dE.selection.model, 'hy4flash-free');
    assert.equal(dE.selection.creditMultiplier, 0);
    assert.ok(dE.reason.length > 0);

    console.log(
      '[Quota Test 1 - Cascade Transitions]',
      JSON.stringify([
        { step: 'A', action: dA.action, region: dA.targetRegion, acc: dA.targetAccountId },
        { step: 'B', action: dB.action, region: dB.targetRegion, acc: dB.targetAccountId, suspend: dB.suspendAccountId },
        { step: 'C', action: dC.action, region: dC.targetRegion, acc: dC.targetAccountId },
        { step: 'D_direct_cn', action: dDDirect.action, region: dDDirect.targetRegion, acc: dDDirect.targetAccountId, suspend: dDDirect.suspendAccountId },
        { step: 'E', action: dE.action, model: `${dE.selection.provider}/${dE.selection.model}`, reason: dE.reason },
      ]),
    );
  });

  it('2. 中途手动热调高 global 号 1 上限 -> 立即生成恢复入池意图，并可重新放行', () => {
    const day1 = makeDayMs(2026, 12, 4, 15, 0);
    const ledger = new QuotaLedger({ freeFallback: FREE_L1 }, day1);

    ledger.updateAccountLimit('global', 'g1', 20, { accountName: 'Global-1', nowMs: day1 });
    ledger.updateAccountLimit('global', 'g2', 30, { accountName: 'Global-2', nowMs: day1 });
    ledger.reconcileBalance('global', 'g1', 'Global-1', 100, day1);
    ledger.reconcileBalance('global', 'g1', 'Global-1', 80, day1 + 1000); // spent = 20

    const pool: PoolSnapshot = {
      global: {
        activeAccountId: 'g1',
        accounts: [
          { accountId: 'g1', accountName: 'Global-1', inPool: true },
          { accountId: 'g2', accountName: 'Global-2', inPool: true },
        ],
      },
    };

    // Trigger suspension of g1
    const rot = ledger.resolveRouteWithQuota(GLOBAL_L2, [CN_L2, FREE_L1], pool, { nowMs: day1 + 2000 });
    assert.equal(rot.action, 'rotate_same_region');
    assert.equal(rot.suspendAccountId, 'g1');
    assert.deepEqual(ledger.getSuspendedAccountIds('global'), ['g1']);

    // Hot raise g1 limit from 20 to 50 -> immediate restore_to_pool intent
    const updateRes = ledger.updateAccountLimit('global', 'g1', 50, { nowMs: day1 + 3000 });
    assert.equal(updateRes.restoreIntents.length, 1);
    assert.equal(updateRes.restoreIntents[0].action, 'restore_to_pool');
    assert.equal(updateRes.restoreIntents[0].region, 'global');
    assert.equal(updateRes.restoreIntents[0].accountId, 'g1');
    assert.deepEqual(ledger.getSuspendedAccountIds('global'), []);

    // Adapter restores g1 -> subsequent check allows g1 again (spent 20 < 50)
    const afterRestore = ledger.resolveRouteWithQuota(GLOBAL_L2, [CN_L2, FREE_L1], pool, {
      nowMs: day1 + 4000,
    });
    assert.equal(afterRestore.action, 'allow');
    assert.equal(afterRestore.targetAccountId, 'g1');
  });

  it('3. 跨自然日自动清零：仅恢复 suspendedByRouter 中的账号，绝不碰用户原本未勾选的账号', () => {
    const day1 = makeDayMs(2026, 12, 4, 23, 50);
    const day2 = makeDayMs(2026, 12, 5, 0, 5);
    const ledger = new QuotaLedger({ freeFallback: FREE_L1 }, day1);

    ledger.updateAccountLimit('global', 'g1', 20, { accountName: 'Global-1', nowMs: day1 });
    ledger.updateAccountLimit('global', 'g2', 30, { accountName: 'Global-2', nowMs: day1 });
    ledger.updateAccountLimit('cn', 'c1', 50, { accountName: 'CN-1', nowMs: day1 });
    ledger.updateAccountLimit('cn', 'c2', 40, { accountName: 'CN-2', nowMs: day1 });

    ledger.reconcileBalance('global', 'g1', 'Global-1', 100, day1);
    ledger.reconcileBalance('global', 'g1', 'Global-1', 80, day1 + 1000); // 20/20
    ledger.reconcileBalance('cn', 'c1', 'CN-1', 200, day1);
    ledger.reconcileBalance('cn', 'c1', 'CN-1', 150, day1 + 1000); // 50/50

    const pool: PoolSnapshot = {
      global: {
        activeAccountId: 'g1',
        accounts: [
          { accountId: 'g1', accountName: 'Global-1', inPool: true },
          { accountId: 'g2', accountName: 'Global-2', inPool: true },
          // Manually unchecked by user: must NEVER be restored by rollover
          { accountId: 'g_manual_off', accountName: 'Global-Unchecked', inPool: false },
        ],
      },
      cn: {
        activeAccountId: 'c1',
        accounts: [
          { accountId: 'c1', accountName: 'CN-1', inPool: true },
          { accountId: 'c2', accountName: 'CN-2', inPool: true },
        ],
      },
    };

    // Router suspends g1 (global) and c1 (cn)
    ledger.resolveRouteWithQuota(GLOBAL_L2, [FREE_L1], pool, { nowMs: day1 + 2000 });
    ledger.resolveRouteWithQuota(CN_L2, [FREE_L1], pool, { nowMs: day1 + 2000 });
    assert.deepEqual(ledger.getSuspendedAccountIds('global'), ['g1']);
    assert.deepEqual(ledger.getSuspendedAccountIds('cn'), ['c1']);

    // Cross local midnight into 2026-12-05
    const restoreIntents = ledger.checkDayRollover(day2);
    assert.equal(ledger.getCurrentDayKey(), formatLocalDayKey(day2));
    assert.equal(restoreIntents.length, 2);
    assert.deepEqual(
      restoreIntents.map((i) => `${i.region}:${i.accountId}`).sort(),
      ['cn:c1', 'global:g1'],
    );
    assert.equal(
      restoreIntents.some((i) => i.accountId === 'g_manual_off'),
      false,
    );

    // All daily spends reset to 0 while limits & lastKnownBalance are preserved
    assert.equal(ledger.getEffectiveSpent('global', 'g1'), 0);
    assert.equal(ledger.getEffectiveSpent('cn', 'c1'), 0);
    assert.equal(ledger.getAccountLedger('global', 'g1')?.dailyLimit, 20);
    assert.equal(ledger.getAccountLedger('global', 'g1')?.lastKnownBalance, 80);
    assert.deepEqual(ledger.getSuspendedAccountIds('global'), []);
    assert.deepEqual(ledger.getSuspendedAccountIds('cn'), []);
  });

  it('4. 签到/兑换余额增加不误记消耗，x0.00 恒记 0，对账清零 inFlight', () => {
    const day1 = makeDayMs(2026, 12, 4, 10, 0);
    const ledger = new QuotaLedger({ inFlightCreditsPer1kTokens: 1, freeFallback: FREE_L1 }, day1);

    ledger.updateAccountLimit('cn', 'c1', 50, { accountName: 'CN-1', nowMs: day1 });
    ledger.reconcileBalance('cn', 'c1', 'CN-1', 100, day1);

    // Daily check-in increases balance from 100 -> 130: netDelta MUST be 0
    const checkinRes = ledger.reconcileBalance('cn', 'c1', 'CN-1', 130, day1 + 1000);
    assert.equal(checkinRes.netDelta, 0);
    assert.equal(checkinRes.ledger.confirmedSpent, 0);

    // Zero multiplier model (x0.00) records 0 in-flight
    const freeUsage = ledger.recordInFlightUsage(
      'cn',
      'c1',
      { inputTokens: 10_000, outputTokens: 5_000 },
      0,
      day1 + 2000,
    );
    assert.equal(freeUsage.addedCredits, 0);
    assert.equal(ledger.getEffectiveSpent('cn', 'c1'), 0);

    // Paid model uses cache-read-weighted billable tokens only (ignores inflated totalTokens)
    const paidUsage = ledger.recordInFlightUsage(
      'cn',
      'c1',
      {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 500,
        totalTokens: 9_999_999,
      },
      2,
      day1 + 3000,
    );
    // (1000 + 500 + 500 * 0.02) / 1000 * 1 * 2 = 3.02 credits
    assert.equal(paidUsage.addedCredits, 3.02);
    assert.equal(paidUsage.ledger.estimatedInFlight, 3.02);
    assert.equal(ledger.getEffectiveSpent('cn', 'c1'), 3.02);

    // Real balance reconcile (130 -> 125) records confirmedSpent = 5 and clears estimatedInFlight to 0
    const reconciled = ledger.reconcileBalance('cn', 'c1', 'CN-1', 125, day1 + 4000);
    assert.equal(reconciled.netDelta, 5);
    assert.equal(reconciled.ledger.confirmedSpent, 5);
    assert.equal(reconciled.ledger.estimatedInFlight, 0);
    assert.equal(ledger.getEffectiveSpent('cn', 'c1'), 5);

    // Free x0.00 route fast-path bypasses quota even if all accounts are capped
    ledger.updateAccountLimit('cn', 'c1', -1, { nowMs: day1 + 5000 });
    const freeRoute = ledger.resolveRouteWithQuota(FREE_L1, [], {}, { nowMs: day1 + 5000 });
    assert.equal(freeRoute.action, 'allow');
  });

  it('5. 默认优先级方向级联：cn(c1 -> c2) -> global(g1 -> g2) -> 免费 L1 兜底与持久化往返', () => {
    const day1 = makeDayMs(2026, 12, 4, 16, 0);
    const ledger = new QuotaLedger({ freeFallback: DEFAULT_ROUTING_TIERS.L1.primary }, day1);

    ledger.updateAccountLimit('cn', 'c1', 15, { accountName: 'CN-1', nowMs: day1 });
    ledger.updateAccountLimit('cn', 'c2', 25, { accountName: 'CN-2', nowMs: day1 });
    ledger.updateAccountLimit('global', 'g1', 35, { accountName: 'Global-1', nowMs: day1 });
    ledger.updateAccountLimit('global', 'g2', 45, { accountName: 'Global-2', nowMs: day1 });

    ledger.reconcileBalance('cn', 'c1', 'CN-1', 100, day1);
    ledger.reconcileBalance('cn', 'c2', 'CN-2', 100, day1);
    ledger.reconcileBalance('global', 'g1', 'Global-1', 100, day1);
    ledger.reconcileBalance('global', 'g2', 'Global-2', 100, day1);

    const pool: PoolSnapshot = {
      cn: {
        activeAccountId: 'c1',
        accounts: [
          { accountId: 'c1', accountName: 'CN-1', inPool: true },
          { accountId: 'c2', accountName: 'CN-2', inPool: true },
        ],
      },
      global: {
        activeAccountId: 'g1',
        accounts: [
          { accountId: 'g1', accountName: 'Global-1', inPool: true },
          { accountId: 'g2', accountName: 'Global-2', inPool: true },
        ],
      },
    };

    const primaryL2 = DEFAULT_ROUTING_TIERS.L2.primary; // workbuddy (cn)
    const fallbackChain = [...DEFAULT_ROUTING_TIERS.L2.fallbacks, DEFAULT_ROUTING_TIERS.L1.primary];

    assert.equal(primaryL2.provider, 'workbuddy');
    assert.equal(DEFAULT_ROUTING_TIERS.L2.fallbacks[0].provider, 'workbuddy-global');

    // Step 1: cn c1 active & under cap -> allow
    const s1 = ledger.resolveRouteWithQuota(primaryL2, fallbackChain, pool, { nowMs: day1 + 1000 });
    assert.equal(s1.action, 'allow');
    assert.equal(s1.targetRegion, 'cn');
    assert.equal(s1.targetAccountId, 'c1');

    // Step 2: cn c1 hits 15 -> rotate_same_region in cn -> c2
    ledger.reconcileBalance('cn', 'c1', 'CN-1', 85, day1 + 2000);
    const s2 = ledger.resolveRouteWithQuota(primaryL2, fallbackChain, pool, { nowMs: day1 + 3000 });
    assert.equal(s2.action, 'rotate_same_region');
    assert.equal(s2.targetRegion, 'cn');
    assert.equal(s2.targetAccountId, 'c2');
    assert.equal(s2.suspendAccountId, 'c1');
    pool.cn!.accounts[0].inPool = false;
    pool.cn!.activeAccountId = 'c2';

    // Step 3: cn c2 hits 25 -> switch_region cn -> global (g1)
    ledger.reconcileBalance('cn', 'c2', 'CN-2', 75, day1 + 4000);
    const s3 = ledger.resolveRouteWithQuota(primaryL2, fallbackChain, pool, { nowMs: day1 + 5000 });
    assert.equal(s3.action, 'switch_region');
    assert.equal(s3.fromRegion, 'cn');
    assert.equal(s3.targetRegion, 'global');
    assert.equal(s3.selection.provider, 'workbuddy-global');
    assert.equal(s3.targetAccountId, 'g1');

    // Step 4: global g1 hits 35 -> rotate_same_region in global -> g2
    ledger.reconcileBalance('global', 'g1', 'Global-1', 65, day1 + 6000);
    const s4 = ledger.resolveRouteWithQuota(
      DEFAULT_ROUTING_TIERS.L2.fallbacks[0],
      [DEFAULT_ROUTING_TIERS.L1.primary],
      pool,
      { nowMs: day1 + 7000 },
    );
    assert.equal(s4.action, 'rotate_same_region');
    assert.equal(s4.targetRegion, 'global');
    assert.equal(s4.targetAccountId, 'g2');
    assert.equal(s4.suspendAccountId, 'g1');
    pool.global!.accounts[0].inPool = false;
    pool.global!.activeAccountId = 'g2';

    // Persistence roundtrip preserves state & suspendedByRouter
    const exported = ledger.exportState();
    const restored = new QuotaLedger({ freeFallback: DEFAULT_ROUTING_TIERS.L1.primary }, day1 + 7500);
    restored.importState(exported, day1 + 7500);
    assert.deepEqual(restored.getSuspendedAccountIds('cn'), ['c1']);
    assert.deepEqual(restored.getSuspendedAccountIds('global'), ['g1']);

    // Step 5: global g2 hits 45 -> downgrade_to_free
    restored.reconcileBalance('global', 'g2', 'Global-2', 55, day1 + 8000);
    const s5 = restored.resolveRouteWithQuota(primaryL2, fallbackChain, pool, { nowMs: day1 + 9000 });
    assert.equal(s5.action, 'downgrade_to_free');
    assert.equal(s5.selection.creditMultiplier, 0);

    // Manual resetAccountUsage restores c1 from suspendedByRouter
    const resetRes = restored.resetAccountUsage('cn', 'c1', day1 + 9500);
    assert.equal(resetRes.ledger.confirmedSpent, 0);
    assert.equal(resetRes.restoreIntents.length, 1);
    assert.equal(resetRes.restoreIntents[0].accountId, 'c1');
  });

  it('6. Bug1 修复：97% 长会话缓存命中不再虚高估算，且单步估算受安全上限保护', () => {
    const day1 = makeDayMs(2026, 12, 4, 17, 0);
    const ledger = new QuotaLedger({}, day1);
    ledger.updateAccountLimit('cn', 'c1', 30, { accountName: 'MiniMax-Acc', nowMs: day1 });

    // Repro: 150,000 cacheReadTokens + 2,000 input + 800 output on MiniMax-M4 (x0.35)
    const step = ledger.recordInFlightUsage(
      'cn',
      'c1',
      {
        inputTokens: 2_000,
        outputTokens: 800,
        cacheReadTokens: 150_000,
        totalTokens: 152_800,
      },
      0.35,
      day1 + 1000,
    );
    // (2000 + 800 + 150000*0.02 = 5800) / 100000 * 0.35 = 0.0203 credits
    assert.ok(step.addedCredits > 0 && step.addedCredits < 0.1, `Expected < 0.1, got ${step.addedCredits}`);
    assert.equal(ledger.isAccountCapped('cn', 'c1'), false);

    // Extreme uncached spike is capped at Math.max(0.5, creditMultiplier * 5) = 1.75
    const spike = ledger.recordInFlightUsage(
      'cn',
      'c1',
      { inputTokens: 5_000_000, outputTokens: 2_000_000 },
      0.35,
      day1 + 2000,
    );
    assert.equal(spike.addedCredits, 1.75);
  });

  it('7. Bug2 修复：reconcileBalance 将被误踢账号真实消耗拉回上限以下时，立即返回恢复入池意图', () => {
    const day1 = makeDayMs(2026, 12, 4, 18, 0);
    const ledger = new QuotaLedger({}, day1);

    ledger.updateAccountLimit('cn', 'c1', 100, { accountName: '归理', nowMs: day1 });
    ledger.updateAccountLimit('cn', 'c2', 100, { accountName: 'CN-2', nowMs: day1 });
    ledger.reconcileBalance('cn', 'c1', '归理', 200, day1);
    ledger.reconcileBalance('cn', 'c2', 'CN-2', 200, day1);

    // Simulate an inflated in-flight estimate putting c1 into suspendedByRouter
    for (let i = 0; i < 60; i += 1) {
      ledger.recordInFlightUsage('cn', 'c1', { inputTokens: 200_000, outputTokens: 50_000 }, 2, day1 + i * 100);
    }
    assert.ok(ledger.getEffectiveSpent('cn', 'c1') >= 100);

    const pool: PoolSnapshot = {
      cn: {
        activeAccountId: 'c1',
        accounts: [
          { accountId: 'c1', accountName: '归理', inPool: true },
          { accountId: 'c2', accountName: 'CN-2', inPool: true },
        ],
      },
    };
    const rot = ledger.resolveRouteWithQuota(CN_L2, [FREE_L1], pool, { nowMs: day1 + 10_000 });
    assert.equal(rot.action, 'rotate_same_region');
    assert.deepEqual(ledger.getSuspendedAccountIds('cn'), ['c1']);

    // Real balance calibration shows only 22.34 was actually spent (200 -> 177.66)
    const reconciled = ledger.reconcileBalance('cn', 'c1', '归理', 177.66, day1 + 20_000);
    assert.equal(reconciled.ledger.confirmedSpent, 22.34);
    assert.equal(reconciled.ledger.estimatedInFlight, 0);
    assert.equal(reconciled.restoreIntents.length, 1);
    assert.equal(reconciled.restoreIntents[0].action, 'restore_to_pool');
    assert.equal(reconciled.restoreIntents[0].accountId, 'c1');
    assert.deepEqual(ledger.getSuspendedAccountIds('cn'), []);
  });
});

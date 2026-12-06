import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import {
  ACTION_PATH,
  Config,
  QuotaLedger,
  RUNTIME_PATH,
  WorkBuddyBridge,
  apply,
  type AgentLike,
  type DshPluginContext,
  type SettingsServiceLike,
} from '../src/index.js';

function makeMockSettings(initialWorkBuddy?: Record<string, unknown>) {
  let revision = 1;
  let wbValue: Record<string, unknown> | undefined = initialWorkBuddy;
  let failNextConflict = false;
  let configuredAuto: boolean | undefined;

  const settings: SettingsServiceLike & {
    configure(p: { auto?: boolean }): () => void;
    setFailNextConflict(): void;
    getConfiguredAuto(): boolean | undefined;
    getWbValue(): Record<string, unknown> | undefined;
  } = {
    configure(p) {
      configuredAuto = p.auto;
      return () => {
        configuredAuto = undefined;
      };
    },
    getConfiguredAuto: () => configuredAuto,
    getWbValue: () => wbValue,
    setFailNextConflict() {
      failNextConflict = true;
    },
    describe() {
      if (!wbValue) return [];
      return [{ ns: 'dsh-connect-workbuddy', revision, value: wbValue }];
    },
    async update(ns, patch, expectedRevision) {
      if (ns !== 'dsh-connect-workbuddy') return;
      if (failNextConflict) {
        failNextConflict = false;
        revision += 1;
        const err = new Error('revision conflict');
        err.name = 'SettingsConflictError';
        throw err;
      }
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        const err = new Error(`expected ${expectedRevision} got ${revision}`);
        err.name = 'SettingsConflictError';
        throw err;
      }
      revision += 1;
      wbValue = { ...(wbValue ?? {}), ...patch };
    },
  };
  return settings;
}

describe('WorkBuddyBridge, Host Runtime & Client UI smoke suite', () => {
  it('1. WorkBuddyBridge: 180s TTL / 30s 防抖、退池防移空保护、版本冲突重试与无插件平滑降级', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'dsh-obj-router-wb-'));
    try {
      // Write a mock .workbuddy-pool.cn.json cooldown file
      await writeFile(
        join(tempDir, '.workbuddy-pool.cn.json'),
        JSON.stringify({
          version: 1,
          probes: {
            c2: { outcome: 'rate-limited', atMs: 1_700_000_000_000, retryAtMs: 1_700_000_500_000 },
          },
        }),
      );

      // Graceful degradation when WorkBuddy settings are absent
      const absentBridge = new WorkBuddyBridge({
        dshHomeDir: tempDir,
        getSettings: () => makeMockSettings(undefined),
        getOrigin: () => undefined,
      });
      assert.equal(absentBridge.readWorkBuddySettings(), undefined);
      assert.deepEqual(await absentBridge.getPoolSnapshot(new QuotaLedger()), {});

      const settings = makeMockSettings({
        accounts: { cn: 'c1', global: 'g1' },
        regions: {
          cn: {
            enabled: true,
            lastCatalog: [
              { id: 'hy4flash-free', creditMultiplier: 0 },
              { id: 'deepseek-v4.1-pro', creditMultiplier: 2 },
            ],
            pool: { enabled: true, memberAccountIds: ['c1', 'c2'], orderAccountIds: [] },
          },
          global: {
            enabled: true,
            lastCatalog: [{ id: 'deepseek-v4.1-pro', creditMultiplier: 2 }],
            pool: { enabled: true, memberAccountIds: ['g1'], orderAccountIds: [] },
          },
        },
      });

      let creditsFetchCount = 0;
      const bridge = new WorkBuddyBridge({
        dshHomeDir: tempDir,
        getSettings: () => settings,
        getOrigin: () => 'http://127.0.0.1:28000',
        fetchImpl: async (url) => {
          if (url.includes('/account-credits')) {
            creditsFetchCount += 1;
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  accounts: [
                    { id: 'c1', accountName: 'CN-1', selected: true, credits: 120 },
                    { id: 'c2', accountName: 'CN-2', selected: false, credits: 80 },
                  ],
                };
              },
            };
          }
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                accountId: 'c1',
                accounts: [
                  { id: 'c1', accountName: 'CN-1', selected: true },
                  { id: 'c2', accountName: 'CN-2', selected: false },
                ],
              };
            },
          };
        },
      });

      const ledger = new QuotaLedger({}, 1_700_000_000_000);
      const t0 = 1_700_000_000_000;

      // First refresh hits loopback
      const r1 = await bridge.refreshAccountCredits('cn', ledger, { nowMs: t0 });
      assert.equal(r1.refreshed, true);
      assert.equal(creditsFetchCount, 1);
      assert.equal(ledger.getAccountLedger('cn', 'c1')?.lastKnownBalance, 120);

      // Within 180s normal TTL -> returns cached without hitting loopback
      const r2 = await bridge.refreshAccountCredits('cn', ledger, { nowMs: t0 + 60_000 });
      assert.equal(r2.fromCache, true);
      assert.equal(creditsFetchCount, 1);

      // Force within 30s -> throttled
      const r3 = await bridge.refreshAccountCredits('cn', ledger, { force: true, nowMs: t0 + 10_000 });
      assert.equal(r3.throttled, true);
      assert.equal(creditsFetchCount, 1);

      // Force after >= 30s -> refreshes
      const r4 = await bridge.refreshAccountCredits('cn', ledger, { force: true, nowMs: t0 + 35_000 });
      assert.equal(r4.refreshed, true);
      assert.equal(creditsFetchCount, 2);

      // Pool snapshot picks up cooldown from .workbuddy-pool.cn.json
      const snap = await bridge.getPoolSnapshot(ledger, t0);
      assert.equal(snap.cn?.activeAccountId, 'c1');
      assert.equal(snap.cn?.accounts.find((a) => a.accountId === 'c2')?.inCooldown, true);

      // Suspend c1 retries on revision conflict and succeeds while keeping c2
      settings.setFailNextConflict();
      const sus1 = await bridge.suspendAccount('cn', 'c1');
      assert.equal(sus1.applied, true);
      assert.deepEqual(sus1.memberAccountIds, ['c2']);

      // Refuses to empty global pool (only g1 in pool) per LOCAL_SPEC.md §2.4
      const susEmpty = await bridge.suspendAccount('global', 'g1');
      assert.equal(susEmpty.applied, false);
      assert.equal(susEmpty.blockedEmptyPool, true);

      // Restore c1 back to cn pool
      const res1 = await bridge.restoreAccount('cn', 'c1');
      assert.equal(res1.applied, true);
      assert.deepEqual(res1.memberAccountIds, ['c2', 'c1']);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('2. Host apply(ctx, config): 热配置 schema、防冲突拦截、斜杠命令与 Loopback API', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'dsh-obj-router-host-'));
    try {
      // Verify all editable top-level Config fields carry volatile metadata
      for (const key of [
        'enabled',
        'autoRotatePool',
        'excludedPresets',
        'routeSubagents',
        'tiers',
        'detector',
        'accountLimits',
        'hardBudgetStopEnabled',
      ]) {
        assert.equal(
          Boolean((Config as any).dict?.[key]?.meta?.volatile),
          true,
          `Config.${key} must be .volatile()`,
        );
      }

      const emitter = new EventEmitter();
      const routes = new Map<string, (req: any, res: any) => Promise<void> | void>();
      let registeredCmd: any;
      const settings = makeMockSettings({
        accounts: { cn: 'c1', global: 'g1' },
        regions: {
          cn: {
            enabled: true,
            lastCatalog: [
              { id: 'hy4flash-free', creditMultiplier: 0 },
              { id: 'deepseek-v4.1-pro', creditMultiplier: 2 },
            ],
            pool: { enabled: true, memberAccountIds: ['c1', 'c2'] },
          },
          global: {
            enabled: true,
            lastCatalog: [{ id: 'deepseek-v4.1-pro', creditMultiplier: 2 }],
            pool: { enabled: true, memberAccountIds: ['g1', 'g2'] },
          },
        },
      });

      const webServer = {
        port: 28000,
        getOrigin: () => 'http://127.0.0.1:28000',
        register(route: any) {
          routes.set(route.path, route.handler);
          return () => routes.delete(route.path);
        },
      };

      const commands = {
        register(def: any) {
          registeredCmd = def;
          return () => {
            registeredCmd = undefined;
          };
        },
      };

      const llm = {
        async resolveModelInfo(provider: string, model: string) {
          if (model === 'hy4flash-free') {
            return { provider, id: model, reasoning: { efforts: [{ id: 'off' }], defaultEffort: 'off' } };
          }
          return {
            provider,
            id: model,
            reasoning: { efforts: [{ id: 'medium' }, { id: 'high' }, { id: 'max' }], defaultEffort: 'high' },
          };
        },
      };

      const disposers: Array<() => void> = [];
      const ctx: DshPluginContext = {
        settings,
        llm,
        effect(fn) {
          const d = fn();
          if (typeof d === 'function') disposers.push(d);
          return () => d?.();
        },
        on(event, listener) {
          emitter.on(event, listener);
          return () => emitter.off(event, listener);
        },
        get(serviceName) {
          if (serviceName === 'webServer') return webServer;
          if (serviceName === 'commands') return commands;
          if (serviceName === 'agentPresets') return { composedPreset: () => 'claude-code' };
          return undefined;
        },
        inject(deps, cb) {
          if (deps.includes('webServer') || deps.includes('commands')) {
            cb(ctx);
          }
          return () => {};
        },
      };

      const ledgerPath = join(tempDir, 'objective-router-ledger.json');
      const liveConfig = {
        enabled: { get: () => true },
        autoRotatePool: { get: () => true },
        excludedPresets: { get: () => ['tiered'] },
        routeSubagents: { get: () => false },
        accountLimits: { get: () => ({ cn: { c1: 50 }, global: {} }) },
        hardBudgetStopEnabled: { get: () => false },
      };

      // Dynamically call applyObjectiveRouter with isolated temp paths
      const { applyObjectiveRouter } = await import('../src/runtime/plugin.js');
      applyObjectiveRouter(ctx, liveConfig, {
        dshHomeDir: tempDir,
        ledgerFilePath: ledgerPath,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          async json() {
            return {
              accountId: 'c1',
              accounts: [
                { id: 'c1', accountName: 'CN-1', selected: true, credits: 100 },
                { id: 'c2', accountName: 'CN-2', selected: false, credits: 100 },
              ],
            };
          },
        }),
      });

      assert.equal(settings.getConfiguredAuto(), false);
      assert.ok(routes.has(RUNTIME_PATH));
      assert.ok(routes.has(ACTION_PATH));
      assert.equal(registeredCmd?.name, 'objroute');

      let currentModel: any = { provider: 'workbuddy', model: 'deepseek-v4.1-pro', reasoningEffort: 'high' };
      const selections: any[] = [];
      const agent: AgentLike = {
        ctx: {},
        session: { id: 'sess-host-01', header: { origin: 'user', agentPreset: 'claude-code' } },
        model: {
          current: () => currentModel,
          select(sel) {
            currentModel = sel;
            selections.push(sel);
          },
        },
      };

      emitter.emit('agent/created', { agent });

      // Synthetic message must NOT trigger L1 reset
      emitter.emit('agent/inbox/inserted', { agent, message: { source: { kind: 'dsh-ops:step-tail' } } });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(selections.length, 0);

      // Real user message resets to L1 free model
      emitter.emit('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(currentModel.model, 'hy4flash-free');

      // llm/stream passes frozen options through intact without mutation
      const streamListeners = emitter.listeners('llm/stream');
      assert.equal(streamListeners.length, 1);
      const frozenOpts = Object.freeze({
        provider: 'workbuddy',
        model: 'deepseek-v4.1-pro',
        sessionId: 'sess-host-01',
      });
      const yielded: any[] = [];
      for await (const chunk of streamListeners[0](frozenOpts, async function* () {
        yield { type: 'text-delta', text: 'ok' };
        yield { type: 'usage', usage: { inputTokens: 1000, outputTokens: 500 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })) {
        yielded.push(chunk);
      }
      assert.equal(yielded.length, 3);
      assert.equal(yielded[2].type, 'finish');

      // Slash command /objroute status & lock
      const statusOut = await registeredCmd.handler({ agent, rawInput: 'status' });
      assert.equal(statusOut.kind, 'success');
      assert.ok(statusOut.text.includes('CN-1'));

      const lockOut = await registeredCmd.handler({ agent, rawInput: 'lock L2' });
      assert.equal(lockOut.kind, 'success');
      assert.equal(currentModel.provider, 'workbuddy');
      assert.equal(currentModel.model, 'deepseek-v4.1-pro');

      // Non-loopback HTTP request is rejected with 403
      let status403 = 0;
      await routes.get(RUNTIME_PATH)!(
        { method: 'GET', headers: {}, socket: { remoteAddress: '192.168.1.55' } },
        {
          writableEnded: false,
          statusCode: 200,
          setHeader() {},
          end() {
            status403 = this.statusCode;
          },
        },
      );
      assert.equal(status403, 403);

      // Loopback HTTP GET /runtime returns JSON payload
      let body200 = '';
      await routes.get(RUNTIME_PATH)!(
        { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
        {
          writableEnded: false,
          statusCode: 200,
          setHeader() {},
          end(chunk: string) {
            body200 = chunk;
          },
        },
      );
      const parsedRuntime = JSON.parse(body200);
      assert.equal(parsedRuntime.ok, true);
      assert.equal(parsedRuntime.regions.cn.accounts.length, 2);

      for (const dispose of disposers) dispose();
      await new Promise((r) => setTimeout(r, 35));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('3. lib/client.js 浏览器模块格式、Slot 注册与无 ESM 语法冒烟测试', async () => {
    const clientCode = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8');
    assert.equal(/\bexport\s+(default|const|function|class)\b/.test(clientCode), false);
    assert.equal(/\bimport\s+[\w{*]/.test(clientCode), false);

    let registeredRegistration: any;
    let slotMeta: any;
    const sandbox: any = {
      window: {
        __ModuleLoader__: {
          load(reg: any) {
            registeredRegistration = reg;
          },
        },
      },
      URL,
      console,
      setInterval,
      clearInterval,
    };

    vm.runInNewContext(clientCode, sandbox, { filename: 'lib/client.js' });
    assert.equal(registeredRegistration.id, 'dsh-objective-router');

    const fakeReact = {
      createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }),
      useState: (init: any) => [init, () => {}],
      useCallback: (fn: any) => fn,
      useEffect: () => {},
    };
    const mod = registeredRegistration.factory((id: string) => {
      if (id === 'react') return fakeReact;
      throw new Error(`unexpected require ${id}`);
    });

    assert.equal(mod.name, 'dsh-objective-router');
    assert.deepEqual([...mod.inject], ['slots', 'locale', 'remote', 'remote.settings', 'remote.session']);

    const mockRemote = {
      $on: () => () => {},
      settings: { describe: async () => ({ ok: true, value: { namespaces: [] } }) },
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [] } }) },
    };

    let registeredComponent: any;
    mod.apply({
      get: (name: string) => (name === 'remote' ? mockRemote : undefined),
      effect: (fn: any) => fn(),
      slots: {
        inject: (_slot: string, fn: any) => fn(),
        register: (meta: any, comp: any) => {
          slotMeta = meta;
          registeredComponent = comp;
          return () => {};
        },
      },
    });

    assert.equal(slotMeta.name, 'settings.section');
    assert.equal(slotMeta.id, 'objective-router');
    assert.equal(slotMeta.order, 35);
    assert.equal(slotMeta.label(), '客观智能路由');

    const vnode = registeredComponent({ remote: mockRemote });
    assert.ok(vnode);

    // Bug 2 & Bug 4 checks on SettingsPage rendered VDOM when runtime & val are loaded
    let stateIdx = 0;
    const mockVal = {
      enabled: true,
      autoRotatePool: true,
      excludedPresets: ['tiered'],
      tiers: {
        L1: { primary: { provider: 'workbuddy', model: 'hy4flash-free' }, fallbacks: [] },
        L2: {
          primary: { provider: 'workbuddy', model: 'deepseek-v4.1-pro' },
          fallbacks: [{ provider: 'workbuddy-global', model: 'deepseek-v4.1-pro' }],
        },
        L3: {
          primary: { provider: 'workbuddy', model: 'deepseek-v4.1-pro' },
          fallbacks: [{ provider: 'workbuddy-global', model: 'deepseek-v4.1-pro' }],
        },
      },
      detector: { preset: 'balanced' },
      accountLimits: { cn: { c1: 100 }, global: {} },
    };
    const mockRuntime = {
      dayKey: '2026-12-04',
      catalogMultipliers: { workbuddy: { 'hy4flash-free': 0, 'deepseek-v4.1-pro': 2 } },
      regions: {
        cn: {
          accounts: [
            {
              accountId: 'c1',
              accountName: '归理',
              inPool: false,
              suspendedByRouter: false,
              balance: 3950.40000001,
              effectiveSpent: 22.3400000001,
              dailyLimit: 100,
              capped: false,
            },
          ],
        },
        global: { accounts: [] },
      },
      activeSessions: [],
      auditLogs: [],
    };
    const statefulReact = {
      createElement: (type: any, props: any, ...children: any[]) => {
        if (typeof type === 'function') {
          return type({ ...(props ?? {}), children });
        }
        return { type, props, children };
      },
      useState: (init: any) => {
        const idx = stateIdx++;
        if (idx === 1) return [mockVal, () => {}];
        if (idx === 2) return [{ groups: [{ id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'hy4flash-free', name: 'HY4 Flash', reasoning: { efforts: [{ id: 'off' }] } }] }] }, () => {}];
        if (idx === 3) return [mockRuntime, () => {}];
        return [init, () => {}];
      },
      useCallback: (fn: any) => fn,
      useEffect: () => {},
    };
    const statefulMod = registeredRegistration.factory((id: string) => {
      if (id === 'react') return statefulReact;
      throw new Error(`unexpected require ${id}`);
    });
    let comp2: any;
    statefulMod.apply({
      get: (name: string) => (name === 'remote' ? mockRemote : undefined),
      effect: (fn: any) => fn(),
      slots: {
        inject: (_slot: string, fn: any) => fn(),
        register: (_meta: any, comp: any) => {
          comp2 = comp;
          return () => {};
        },
      },
    });
    const renderedTree = JSON.stringify(comp2({ remote: mockRemote }));
    // Bug 4: floating-point precision artifacts eliminated
    assert.ok(renderedTree.includes('实时余额: 3950.4'));
    assert.ok(renderedTree.includes('今日已用: 22.34'));
    assert.equal(renderedTree.includes('3950.40000001'), false);
    // Bug 2: manual restore button appears whenever !inPool
    assert.ok(renderedTree.includes('重新入池'));
    // Bug 4: overflow guards present on Section 2 selects
    assert.ok(renderedTree.includes('"minWidth":0'));
    assert.ok(renderedTree.includes('"boxSizing":"border-box"'));
  });

  it('4. Bug1 & Bug2 集成测试：预踢号/预熔断前强制 15s 真实校准阻止误踢误熔断，且支持手动恢复未入池账号', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'dsh-obj-router-calib-'));
    try {
      const emitter = new EventEmitter();
      const routes = new Map<string, (req: any, res: any) => Promise<void> | void>();
      let creditsCalls = 0;
      let currentCredits = 100;

      const settings = makeMockSettings({
        accounts: { cn: 'c1', global: 'g1' },
        regions: {
          cn: {
            enabled: true,
            lastCatalog: [
              { id: 'hy4flash-free', creditMultiplier: 0 },
              { id: 'deepseek-v4.1-pro', creditMultiplier: 2 },
            ],
            pool: { enabled: true, memberAccountIds: ['c1', 'c2'] },
          },
          global: {
            enabled: true,
            lastCatalog: [{ id: 'deepseek-v4.1-pro', creditMultiplier: 2 }],
            pool: { enabled: true, memberAccountIds: ['g1', 'g2'] },
          },
        },
      });

      const ctx: DshPluginContext = {
        settings,
        llm: {
          async resolveModelInfo(provider: string, model: string) {
            return { provider, id: model, reasoning: { efforts: [{ id: 'high' }], defaultEffort: 'high' } };
          },
        },
        effect(fn) {
          const d = fn();
          return () => d?.();
        },
        on(event, listener) {
          emitter.on(event, listener);
          return () => emitter.off(event, listener);
        },
        get(name) {
          if (name === 'webServer') {
            return {
              port: 28000,
              getOrigin: () => 'http://127.0.0.1:28000',
              register(route: any) {
                routes.set(route.path, route.handler);
                return () => routes.delete(route.path);
              },
            };
          }
          return undefined;
        },
        inject(deps, cb) {
          if (deps.includes('webServer')) cb(ctx);
          return () => {};
        },
      };

      const ledgerPath = join(tempDir, 'objective-router-ledger.json');
      // Pre-seed ledger with bloated estimatedInFlight = 45 (> limit 30) while confirmedSpent = 0
      // and lastReconciledAtMs older than 15s
      await writeFile(
        ledgerPath,
        JSON.stringify({
          version: 1,
          currentDayKey: '2026-12-04',
          accounts: [
            {
              region: 'cn',
              accountId: 'c1',
              accountName: 'CN-1',
              dailyLimit: 30,
              confirmedSpent: 0,
              estimatedInFlight: 45,
              lastKnownBalance: 100,
              dayKey: '2026-12-04',
            },
          ],
          suspendedByRouter: { global: [], cn: [] },
        }),
      );

      // Keep dayKey matching today's local dayKey
      const todayKey = new QuotaLedger().getCurrentDayKey();
      const rawSeed = JSON.parse(await readFile(ledgerPath, 'utf8'));
      rawSeed.currentDayKey = todayKey;
      rawSeed.accounts[0].dayKey = todayKey;
      await writeFile(ledgerPath, JSON.stringify(rawSeed));

      const { applyObjectiveRouter } = await import('../src/runtime/plugin.js');
      applyObjectiveRouter(ctx, {
        enabled: { get: () => true },
        autoRotatePool: { get: () => true },
        accountLimits: { get: () => ({ cn: { c1: 30, c2: 30 }, global: {} }) },
        hardBudgetStopEnabled: { get: () => true },
      }, {
        dshHomeDir: tempDir,
        ledgerFilePath: ledgerPath,
        fetchImpl: async (url) => {
          if (url.includes('/account-credits')) {
            creditsCalls += 1;
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  accounts: [
                    { id: 'c1', accountName: 'CN-1', selected: true, credits: currentCredits },
                    { id: 'c2', accountName: 'CN-2', selected: false, credits: 100 },
                  ],
                };
              },
            };
          }
          return {
            ok: true,
            status: 200,
            async json() {
              return { accountId: 'c1', accounts: [{ id: 'c1', accountName: 'CN-1' }, { id: 'c2', accountName: 'CN-2' }] };
            },
          };
        },
      });

      // Allow startup loadInto to finish
      await new Promise((r) => setTimeout(r, 35));

      // Real upstream balance only dropped from 100 -> 95.41 (confirmedSpent = 4.59 < 30)
      currentCredits = 95.41;

      // Hard-budget stop gate in llm/stream sees estimatedInFlight=45 >= 30,
      // MUST trigger real calibration first, discover real spent=4.59 < 30, and NOT circuit-break!
      const streamListeners = emitter.listeners('llm/stream');
      const frozenOpts = Object.freeze({
        provider: 'workbuddy',
        model: 'deepseek-v4.1-pro',
        sessionId: 'sess-calib-01',
      });
      const chunks: any[] = [];
      for await (const c of streamListeners[0](frozenOpts, async function* () {
        yield { type: 'text-delta', text: 'allowed-after-calibration' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })) {
        chunks.push(c);
      }

      assert.ok(creditsCalls >= 1, 'Expected mandatory real credits calibration before circuit-break');
      assert.equal(chunks[0].type, 'text-delta');
      assert.equal(chunks[1].reason.kind, 'stop');
      // c1 MUST remain in memberAccountIds (not suspended)
      assert.deepEqual((settings.getWbValue() as any).regions.cn.pool.memberAccountIds, ['c1', 'c2']);

      // Simulate c1 manually removed from memberAccountIds, then restored via POST /action restore_account
      await settings.update('dsh-connect-workbuddy', {
        regions: {
          ...(settings.getWbValue() as any).regions,
          cn: {
            ...(settings.getWbValue() as any).regions.cn,
            pool: { enabled: true, memberAccountIds: ['c2'] },
          },
        },
      });
      let restoreResp = '';
      const reqStream: any = {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(JSON.stringify({ action: 'restore_account', region: 'cn', accountId: 'c1' }));
        },
      };
      await routes.get(ACTION_PATH)!(reqStream, {
        writableEnded: false,
        statusCode: 200,
        setHeader() {},
        end(chunk: string) {
          restoreResp = chunk;
        },
      });
      const parsedRestore = JSON.parse(restoreResp);
      assert.equal(parsedRestore.ok, true);
      assert.deepEqual(parsedRestore.mutation.memberAccountIds, ['c2', 'c1']);
      // Real confirmedSpent (4.59) is preserved, not wiped!
      const c1Row = parsedRestore.runtime.regions.cn.accounts.find((a: any) => a.accountId === 'c1');
      assert.equal(c1Row.confirmedSpent, 4.59);

      await new Promise((r) => setTimeout(r, 35));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('5. 尊重手动切模型、/objroute unlock 恢复自动路由，以及 L1 异常结束后优先切向 fallback', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'dsh-obj-router-manual-'));
    try {
      const emitter = new EventEmitter();
      const routes = new Map<string, (req: any, res: any) => Promise<void> | void>();
      let registeredCmd: any;

      const settings = makeMockSettings({
        accounts: { cn: 'c1', global: 'g1' },
        regions: {
          cn: {
            enabled: true,
            lastCatalog: [
              { id: 'hy4flash-free', creditMultiplier: 0 },
              { id: 'minimax-m4', creditMultiplier: 0.35 },
            ],
            pool: { enabled: true, memberAccountIds: ['c1'] },
          },
          global: {
            enabled: true,
            lastCatalog: [
              { id: 'deepseek-v4.1-flash', creditMultiplier: 0 },
              { id: 'deepseek-v4.1-flash-sg', creditMultiplier: 0.03 },
            ],
            pool: { enabled: true, memberAccountIds: ['g1'] },
          },
        },
      });

      const ctx: DshPluginContext = {
        settings,
        llm: {
          async resolveModelInfo(provider: string, model: string) {
            return {
              provider,
              id: model,
              reasoning: { efforts: [{ id: 'high' }, { id: 'max' }], defaultEffort: 'high' },
            };
          },
        },
        effect(fn) {
          const d = fn();
          return () => d?.();
        },
        on(event, listener) {
          emitter.on(event, listener);
          return () => emitter.off(event, listener);
        },
        get(name) {
          if (name === 'webServer') {
            return {
              port: 28000,
              getOrigin: () => 'http://127.0.0.1:28000',
              register(route: any) {
                routes.set(route.path, route.handler);
                return () => routes.delete(route.path);
              },
            };
          }
          if (name === 'commands') {
            return {
              register(def: any) {
                registeredCmd = def;
                return () => {
                  registeredCmd = undefined;
                };
              },
            };
          }
          return undefined;
        },
        inject(deps, cb) {
          if (deps.includes('webServer') || deps.includes('commands')) cb(ctx);
          return () => {};
        },
      };

      const ledgerPath = join(tempDir, 'objective-router-ledger.json');
      const { applyObjectiveRouter } = await import('../src/runtime/plugin.js');
      applyObjectiveRouter(
        ctx,
        {
          enabled: { get: () => true },
          autoRotatePool: { get: () => true },
          tiers: {
            get: () => ({
              L1: {
                tier: 'L1',
                primary: { provider: 'workbuddy-global', model: 'deepseek-v4.1-flash', reasoningEffort: 'max', creditMultiplier: 0 },
                fallbacks: [{ provider: 'workbuddy-global', model: 'deepseek-v4.1-flash-sg', reasoningEffort: 'max', creditMultiplier: 0.03 }],
              },
              L2: {
                tier: 'L2',
                primary: { provider: 'workbuddy', model: 'minimax-m4', reasoningEffort: 'max', creditMultiplier: 0.35 },
                fallbacks: [],
              },
              L3: {
                tier: 'L3',
                primary: { provider: 'workbuddy', model: 'minimax-m4', reasoningEffort: 'max', creditMultiplier: 0.35 },
                fallbacks: [],
              },
            }),
          },
          detector: {
            get: () => ({
              preset: 'sensitive',
              guiSpinThreshold: 2,
            }),
          },
        },
        {
          dshHomeDir: tempDir,
          ledgerFilePath: ledgerPath,
          fetchImpl: async () => ({
            ok: true,
            status: 200,
            async json() {
              return { accounts: [{ id: 'g1', accountName: 'G-1', selected: true, credits: 100 }] };
            },
          }),
        },
      );

      let currentModel: any = { provider: 'workbuddy-global', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' };
      const selections: any[] = [];
      const agent: AgentLike = {
        ctx: {},
        session: { id: 'sess-manual-01', header: { origin: 'user', agentPreset: 'claude-code' } },
        model: {
          current: () => currentModel,
          select(sel) {
            currentModel = sel;
            selections.push(sel);
          },
        },
      };

      emitter.emit('agent/created', { agent });

      // 1. Initial user message routes to L1 primary (deepseek-v4.1-flash)
      emitter.emit('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(currentModel.model, 'deepseek-v4.1-flash');

      // 2. L1 turn ends with error -> next user message prefers distinct L1 fallback (deepseek-v4.1-flash-sg)
      emitter.emit('session/event', agent.session, {
        type: 'turn/end',
        data: { reason: { kind: 'error', failure: { code: 'REQUEST_TOO_LARGE' } } },
      });
      await new Promise((r) => setTimeout(r, 15));

      emitter.emit('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(currentModel.model, 'deepseek-v4.1-flash-sg');

      // 3. User manually switches model to google/gemini-4-hydrogen
      currentModel = { provider: 'google', model: 'gemini-4-hydrogen', reasoningEffort: 'high' };
      emitter.emit('session/event', agent.session, {
        type: 'model/selection',
        data: { provider: 'google', model: 'gemini-4-hydrogen' },
      });
      await new Promise((r) => setTimeout(r, 15));

      const selectionCountBeforeUserMsg = selections.length;
      // Subsequent user message MUST NOT reset back to L1
      emitter.emit('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(currentModel.provider, 'google');
      assert.equal(currentModel.model, 'gemini-4-hydrogen');
      assert.equal(selections.length, selectionCountBeforeUserMsg);

      // Even if steps thrash/spin on GUI, step/end MUST NOT override user's manual model
      for (let i = 0; i < 3; i += 1) {
        emitter.emit('session/event', agent.session, {
          type: 'tool/result',
          data: { message: { toolCallId: `c-${i}`, toolName: 'read_image', isError: false } },
        });
        emitter.emit('session/event', agent.session, { type: 'step/end' });
      }
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(currentModel.provider, 'google');
      assert.equal(currentModel.model, 'gemini-4-hydrogen');
      assert.equal(selections.length, selectionCountBeforeUserMsg);

      // /objroute status & /runtime show manualOverride
      const statusOut = await registeredCmd.handler({ agent, rawInput: 'status' });
      assert.equal(statusOut.kind, 'success');
      assert.ok(statusOut.text.includes('google/gemini-4-hydrogen'));

      let body200 = '';
      await routes.get(RUNTIME_PATH)!(
        { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
        {
          writableEnded: false,
          statusCode: 200,
          setHeader() {},
          end(chunk: string) {
            body200 = chunk;
          },
        },
      );
      const runtimeJson = JSON.parse(body200);
      const sessRow = runtimeJson.activeSessions.find((s: any) => s.sessionId === 'sess-manual-01');
      assert.equal(sessRow.manualOverride?.provider, 'google');
      assert.equal(sessRow.manualOverride?.model, 'gemini-4-hydrogen');

      // 4. /objroute unlock clears manualOverride and restores auto-routing on next user turn
      const unlockOut = await registeredCmd.handler({ agent, rawInput: 'unlock' });
      assert.equal(unlockOut.kind, 'success');

      emitter.emit('agent/inbox/inserted', { agent, message: { source: { kind: 'user' } } });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(currentModel.provider, 'workbuddy-global');
      assert.equal(currentModel.model, 'deepseek-v4.1-flash');

      await new Promise((r) => setTimeout(r, 35));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

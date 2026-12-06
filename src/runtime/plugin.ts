import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import z from '@deepseek-ai/schemastery';
import { AtomicLedgerStore, resolveDshHomeDir } from '../adapters/ledger-store.js';
import {
  DEFAULT_CREDITS_CALIBRATION_MIN_INTERVAL_MS,
  WorkBuddyBridge,
  unwrapVolatileDeep,
  type FetchLike,
  type RefreshCreditsResult,
  type SettingsServiceLike,
} from '../adapters/workbuddy-bridge.js';
import { DETECTOR_PRESETS, ObjectiveDetector } from '../engine/detector.js';
import { DEFAULT_ROUTING_TIERS, QuotaLedger } from '../engine/quota-ledger.js';
import {
  computeNonCacheReadTokens,
  providerToRegion,
  type DetectorConfig,
  type DetectorPresetName,
  type ModelSelection,
  type PoolSnapshot,
  type QuotaRouteDecision,
  type ReasoningEffortId,
  type RestoreAccountIntent,
  type RouterTier,
  type RoutingTiersConfig,
  type TierRouteConfig,
  type TokenUsage,
  type ToolEventInput,
  type WorkBuddyRegion,
} from '../types.js';

export const PLUGIN_NAME = 'dsh-objective-router';
export const RUNTIME_PATH = '/plugins/dsh-objective-router/runtime';
export const ACTION_PATH = '/plugins/dsh-objective-router/action';

const MAX_AUDIT_LOGS = 50;
const LOOPBACK_ONLY_BODY_BYTES = 65_536;

export interface AuditLogEntry {
  atMs: number;
  kind: 'route' | 'escalate' | 'quota' | 'pool' | 'action' | 'error';
  sessionId?: string;
  fromTier?: RouterTier;
  toTier?: RouterTier;
  score?: number;
  provider?: string;
  model?: string;
  reasons: string[];
  message: string;
}

export interface DetectorSettingsShape {
  preset: DetectorPresetName;
  jaccardThreshold: number;
  readOnlyStreakThreshold: number;
  guiSpinThreshold: number;
  maxTurnDurationSec: number;
  escalateToL2Score: number;
  escalateToL3Score: number;
  enableL3: boolean;
  writeToolPattern: string;
}

export interface ObjectiveRouterPluginConfig {
  enabled: boolean;
  autoRotatePool: boolean;
  excludedPresets: string[];
  routeSubagents: boolean;
  tiers: RoutingTiersConfig;
  detector: DetectorSettingsShape;
  accountLimits: Record<WorkBuddyRegion, Record<string, number>>;
  hardBudgetStopEnabled: boolean;
}

const modelSelectionSchema = z.object({
  provider: z.string().default('workbuddy'),
  model: z.string().default('hy4flash-free'),
  reasoningEffort: z.string(),
  creditMultiplier: z.number(),
});

const tierRouteSchema = (tier: RouterTier, def: TierRouteConfig) =>
  z
    .object({
      tier: z.union([z.const('L1'), z.const('L2'), z.const('L3')]).default(tier),
      primary: modelSelectionSchema.default(def.primary),
      fallbacks: z.array(modelSelectionSchema).default(def.fallbacks),
    })
    .default(def);

export const Config = z.object({
  enabled: z.boolean().default(true).description('启用客观智能路由总开关').volatile(),
  autoRotatePool: z
    .boolean()
    .default(true)
    .description('账号触顶时自动临时移出 WorkBuddy memberAccountIds 并在跨天/提额后恢复')
    .volatile(),
  excludedPresets: z
    .array(z.string())
    .default(['tiered'])
    .description('跳过的 Agent 预设名称列表（避免与独立路由预设震荡）')
    .volatile(),
  routeSubagents: z
    .boolean()
    .default(false)
    .description('是否对本地 subagent 会话生效（默认仅主会话）')
    .volatile(),
  tiers: z
    .object({
      L1: tierRouteSchema('L1', DEFAULT_ROUTING_TIERS.L1),
      L2: tierRouteSchema('L2', DEFAULT_ROUTING_TIERS.L2),
      L3: tierRouteSchema('L3', DEFAULT_ROUTING_TIERS.L3!),
    })
    .default(DEFAULT_ROUTING_TIERS)
    .description('L1/L2/L3 模型路由与跨区备用链配置')
    .volatile(),
  detector: z
    .object({
      preset: z
        .union([z.const('conservative'), z.const('balanced'), z.const('sensitive')])
        .default('balanced'),
      jaccardThreshold: z.number().min(0.1).max(0.95).default(DETECTOR_PRESETS.balanced.jaccardThreshold),
      readOnlyStreakThreshold: z
        .number()
        .step(1)
        .min(1)
        .max(20)
        .default(DETECTOR_PRESETS.balanced.readOnlyStreakThreshold),
      guiSpinThreshold: z
        .number()
        .step(1)
        .min(1)
        .max(20)
        .default(DETECTOR_PRESETS.balanced.guiSpinThreshold),
      maxTurnDurationSec: z
        .number()
        .min(15)
        .max(1800)
        .default(Math.round(DETECTOR_PRESETS.balanced.maxTurnDurationMs / 1000)),
      escalateToL2Score: z.number().min(10).max(500).default(DETECTOR_PRESETS.balanced.escalateToL2Score),
      escalateToL3Score: z.number().min(20).max(800).default(DETECTOR_PRESETS.balanced.escalateToL3Score),
      enableL3: z.boolean().default(DETECTOR_PRESETS.balanced.enableL3),
      writeToolPattern: z
        .string()
        .default((DETECTOR_PRESETS.balanced.writeToolPattern as RegExp).source),
    })
    .default({
      preset: 'balanced',
      jaccardThreshold: DETECTOR_PRESETS.balanced.jaccardThreshold,
      readOnlyStreakThreshold: DETECTOR_PRESETS.balanced.readOnlyStreakThreshold,
      guiSpinThreshold: DETECTOR_PRESETS.balanced.guiSpinThreshold,
      maxTurnDurationSec: Math.round(DETECTOR_PRESETS.balanced.maxTurnDurationMs / 1000),
      escalateToL2Score: DETECTOR_PRESETS.balanced.escalateToL2Score,
      escalateToL3Score: DETECTOR_PRESETS.balanced.escalateToL3Score,
      enableL3: DETECTOR_PRESETS.balanced.enableL3,
      writeToolPattern: (DETECTOR_PRESETS.balanced.writeToolPattern as RegExp).source,
    })
    .description('客观反蠢探针预设与阈值参数')
    .volatile(),
  accountLimits: z
    .object({
      cn: z.dict(z.number()).default({}),
      global: z.dict(z.number()).default({}),
    })
    .default({ cn: {}, global: {} })
    .description('WorkBuddy 分区分账号每日积分上限（0=不限，-1=今日禁用）')
    .volatile(),
  hardBudgetStopEnabled: z
    .boolean()
    .default(false)
    .description('所有付费区均触顶时是否在 llm/stream 硬拦截高倍率请求')
    .volatile(),
});

export interface AgentLike {
  ctx?: unknown;
  session: {
    id: string;
    header?: {
      origin?: string;
      agentPreset?: string;
    };
  };
  model?: {
    current(): Readonly<{ provider: string; model: string; reasoningEffort?: string }> | undefined;
    select(selection: Readonly<{ provider: string; model: string; reasoningEffort?: string }>): void;
  };
}

export interface LlmServiceLike {
  resolveModelInfo(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<{
    provider: string;
    id: string;
    name?: string;
    reasoning?: {
      efforts: Array<{ id: string }>;
      defaultEffort?: string;
    };
  }>;
}

export interface WebServerServiceLike {
  port?: number;
  host?: string;
  protocol?: string;
  getOrigin(): string;
  register(route: {
    kind: 'exact' | 'prefix';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  }): () => void;
}

export interface CommandsServiceLike {
  register(definition: {
    name: string;
    description: string;
    input?: { hint: string };
    handler: (invocation: {
      commandId: string;
      agent: AgentLike;
      rawInput: string;
      signal: AbortSignal;
    }) => { kind: 'success'; text?: string } | { kind: 'error'; text: string } | Promise<any>;
  }): () => void;
}

export interface DshPluginContext {
  settings: SettingsServiceLike & {
    configure(presentation: { auto?: boolean }): () => void;
  };
  llm: LlmServiceLike;
  logger?: {
    info?: (msg: string, ...args: unknown[]) => void;
    warn?: (msg: string, ...args: unknown[]) => void;
    debug?: (msg: string, ...args: unknown[]) => void;
  };
  effect(callback: () => (() => void) | void, label?: string): () => void;
  on(event: string, listener: (...args: any[]) => any): () => void;
  get(serviceName: string): any;
  inject(deps: string[], callback: (subCtx: DshPluginContext) => void): () => void;
}

export interface ApplyRuntimeOptions {
  dshHomeDir?: string;
  ledgerFilePath?: string;
  fetchImpl?: FetchLike;
}

interface StepBuffer {
  textParts: string[];
  tools: ToolEventInput[];
  seenCallIds: Set<string>;
  rawToolCalls: Map<string, { name: string; arguments: string }>;
  usage?: TokenUsage;
}

function resolvePlainConfig(rawConfig: unknown): ObjectiveRouterPluginConfig {
  const plain = unwrapVolatileDeep(rawConfig ?? {}) as Partial<ObjectiveRouterPluginConfig>;
  const detectorRaw = (plain.detector ?? {}) as Partial<DetectorSettingsShape>;
  const preset: DetectorPresetName =
    detectorRaw.preset === 'conservative' ||
    detectorRaw.preset === 'sensitive' ||
    detectorRaw.preset === 'balanced'
      ? detectorRaw.preset
      : 'balanced';
  const presetDefaults = DETECTOR_PRESETS[preset];

  const tiersRaw = (plain.tiers ?? {}) as Partial<RoutingTiersConfig>;
  const normalizeTier = (tier: RouterTier, fallback: TierRouteConfig): TierRouteConfig => {
    const candidate = tiersRaw[tier];
    if (!candidate || !candidate.primary) return fallback;
    return {
      tier,
      primary: { ...candidate.primary },
      fallbacks: Array.isArray(candidate.fallbacks) ? candidate.fallbacks.map((f) => ({ ...f })) : [],
    };
  };

  return {
    enabled: plain.enabled !== false,
    autoRotatePool: plain.autoRotatePool !== false,
    excludedPresets: Array.isArray(plain.excludedPresets) ? plain.excludedPresets : ['tiered'],
    routeSubagents: plain.routeSubagents === true,
    tiers: {
      L1: normalizeTier('L1', DEFAULT_ROUTING_TIERS.L1),
      L2: normalizeTier('L2', DEFAULT_ROUTING_TIERS.L2),
      L3: normalizeTier('L3', DEFAULT_ROUTING_TIERS.L3!),
    },
    detector: {
      preset,
      jaccardThreshold:
        typeof detectorRaw.jaccardThreshold === 'number'
          ? detectorRaw.jaccardThreshold
          : presetDefaults.jaccardThreshold,
      readOnlyStreakThreshold:
        typeof detectorRaw.readOnlyStreakThreshold === 'number'
          ? detectorRaw.readOnlyStreakThreshold
          : presetDefaults.readOnlyStreakThreshold,
      guiSpinThreshold:
        typeof detectorRaw.guiSpinThreshold === 'number'
          ? detectorRaw.guiSpinThreshold
          : presetDefaults.guiSpinThreshold,
      maxTurnDurationSec:
        typeof detectorRaw.maxTurnDurationSec === 'number'
          ? detectorRaw.maxTurnDurationSec
          : Math.round(presetDefaults.maxTurnDurationMs / 1000),
      escalateToL2Score:
        typeof detectorRaw.escalateToL2Score === 'number'
          ? detectorRaw.escalateToL2Score
          : presetDefaults.escalateToL2Score,
      escalateToL3Score:
        typeof detectorRaw.escalateToL3Score === 'number'
          ? detectorRaw.escalateToL3Score
          : presetDefaults.escalateToL3Score,
      enableL3:
        typeof detectorRaw.enableL3 === 'boolean'
          ? detectorRaw.enableL3
          : presetDefaults.enableL3,
      writeToolPattern:
        typeof detectorRaw.writeToolPattern === 'string' && detectorRaw.writeToolPattern.length > 0
          ? detectorRaw.writeToolPattern
          : (presetDefaults.writeToolPattern as RegExp).source,
    },
    accountLimits: {
      cn: { ...(plain.accountLimits?.cn ?? {}) },
      global: { ...(plain.accountLimits?.global ?? {}) },
    },
    hardBudgetStopEnabled: plain.hardBudgetStopEnabled === true,
  };
}

function toDetectorPatch(settings: DetectorSettingsShape): Partial<DetectorConfig> {
  let writeRegex: RegExp | string = DETECTOR_PRESETS[settings.preset].writeToolPattern;
  try {
    writeRegex = new RegExp(settings.writeToolPattern, 'i');
  } catch {
    writeRegex = DETECTOR_PRESETS[settings.preset].writeToolPattern;
  }
  return {
    preset: settings.preset,
    jaccardThreshold: settings.jaccardThreshold,
    readOnlyStreakThreshold: settings.readOnlyStreakThreshold,
    guiSpinThreshold: settings.guiSpinThreshold,
    maxTurnDurationMs: Math.max(1000, Math.round(settings.maxTurnDurationSec * 1000)),
    escalateToL2Score: settings.escalateToL2Score,
    escalateToL3Score: settings.escalateToL3Score,
    enableL3: settings.enableL3,
    writeToolPattern: writeRegex,
  };
}

function extractTextFromAssistantMessage(message: unknown): string {
  if (!message || typeof message !== 'object') return '';
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
      const text = (block as { text?: unknown }).text;
      if (typeof text === 'string' && text.length > 0) parts.push(text);
    }
  }
  return parts.join('\n');
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const cleaned = addr.replace(/^::ffff:/i, '');
  if (cleaned === '127.0.0.1' || cleaned === '::1') return true;
  if (isIP(cleaned) === 4 && cleaned.startsWith('127.')) return true;
  return false;
}

function isLoopbackOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  if (originHeader.startsWith('dsh-app://') || originHeader.startsWith('file://')) return true;
  try {
    const parsed = new URL(originHeader);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

function isRequestLoopback(req: IncomingMessage): boolean {
  const remoteOk = isLoopbackAddress(req.socket?.remoteAddress);
  const originHeader =
    typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  return remoteOk && isLoopbackOrigin(originHeader);
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > LOOPBACK_ONLY_BODY_BYTES) {
      throw new Error('request body too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

export function applyObjectiveRouter(
  ctx: DshPluginContext,
  rawConfig: unknown,
  runtimeOptions: ApplyRuntimeOptions = {},
): void {
  ctx.effect(() => ctx.settings.configure({ auto: false }), 'dsh-objective-router: hide auto form');

  const dshHomeDir = runtimeOptions.dshHomeDir ?? resolveDshHomeDir();
  const ledgerStore = new AtomicLedgerStore(runtimeOptions.ledgerFilePath);

  const initialConfig = resolvePlainConfig(rawConfig);
  const detector = new ObjectiveDetector(toDetectorPatch(initialConfig.detector));
  const quotaLedger = new QuotaLedger({
    freeFallback: initialConfig.tiers.L1.primary,
  });

  let webServerRef: WebServerServiceLike | undefined;
  const bridge = new WorkBuddyBridge({
    dshHomeDir,
    getSettings: () => ctx.settings,
    getOrigin: () => {
      try {
        return webServerRef && webServerRef.port !== undefined ? webServerRef.getOrigin() : undefined;
      } catch {
        return undefined;
      }
    },
    getAutoRotatePool: () => resolvePlainConfig(rawConfig).autoRotatePool,
    fetchImpl: runtimeOptions.fetchImpl,
    logger: ctx.logger,
  });

  const agentsBySession = new Map<string, AgentLike>();
  const lockedTierBySession = new Map<string, RouterTier>();
  const lastRouterSelectedBySession = new Map<string, { provider: string; model: string }>();
  const manualOverrideBySession = new Map<string, { provider: string; model: string; setAtMs: number }>();
  const lastTurnErroredSessions = new Set<string>();
  const stepBuffers = new Map<string, StepBuffer>();
  const auditLogs: AuditLogEntry[] = [];

  const pushAudit = (entry: Omit<AuditLogEntry, 'atMs'>): void => {
    auditLogs.unshift({ atMs: Date.now(), ...entry });
    if (auditLogs.length > MAX_AUDIT_LOGS) {
      auditLogs.length = MAX_AUDIT_LOGS;
    }
  };

  const getStepBuffer = (sessionId: string): StepBuffer => {
    let buf = stepBuffers.get(sessionId);
    if (!buf) {
      buf = {
        textParts: [],
        tools: [],
        seenCallIds: new Set<string>(),
        rawToolCalls: new Map<string, { name: string; arguments: string }>(),
      };
      stepBuffers.set(sessionId, buf);
    }
    return buf;
  };

  const applyRestoreIntents = async (
    intents: RestoreAccountIntent[],
    options: { force?: boolean } = {},
  ): Promise<void> => {
    for (const intent of intents) {
      const res = await bridge.restoreAccount(intent.region, intent.accountId, options);
      pushAudit({
        kind: 'pool',
        reasons: [intent.reason],
        message: res.applied
          ? `恢复入池：${intent.region}/${intent.accountName}`
          : `恢复入池未执行(${intent.region}/${intent.accountName}): ${res.skipped ? 'autoRotatePool已关' : res.error ?? 'unknown'}`,
      });
    }
  };

  const refreshAndApplyRestores = async (
    region: WorkBuddyRegion,
    options: { force?: boolean; minIntervalMs?: number; nowMs?: number } = {},
  ): Promise<RefreshCreditsResult> => {
    const res = await bridge.refreshAccountCredits(region, quotaLedger, options);
    const restores = [...res.rolloverRestoreIntents, ...res.restoreIntents];
    if (restores.length > 0) {
      await applyRestoreIntents(restores);
    }
    if (res.refreshed || restores.length > 0) {
      ledgerStore.scheduleSave(quotaLedger);
    }
    return res;
  };

  const resolveRouteSafely = async (
    primary: ModelSelection,
    fallbacks: ModelSelection[],
    freeFallback: ModelSelection,
    options: { queryFastUsage?: boolean; dryRunFinal?: boolean; nowMs?: number } = {},
  ): Promise<{ decision: QuotaRouteDecision; poolSnapshot: PoolSnapshot }> => {
    const nowMs = options.nowMs ?? Date.now();
    let poolSnapshot = await bridge.getPoolSnapshot(quotaLedger, nowMs, {
      queryFastUsage: options.queryFastUsage,
    });
    const preCheck = quotaLedger.resolveRouteWithQuota(primary, fallbacks, poolSnapshot, {
      freeFallback,
      dryRun: true,
      nowMs,
    });

    if (preCheck.action !== 'allow') {
      const candidateRegions = new Set<WorkBuddyRegion>();
      for (const sel of [primary, ...fallbacks]) {
        const reg = providerToRegion(sel.provider);
        if (reg) candidateRegions.add(reg);
      }

      let calibratedAny = false;
      for (const reg of candidateRegions) {
        const lastFetched = bridge.getLastCreditsFetchedAt(reg);
        if (
          lastFetched === undefined ||
          nowMs - lastFetched >= DEFAULT_CREDITS_CALIBRATION_MIN_INTERVAL_MS
        ) {
          const refreshed = await refreshAndApplyRestores(reg, {
            force: true,
            minIntervalMs: DEFAULT_CREDITS_CALIBRATION_MIN_INTERVAL_MS,
            nowMs,
          });
          if (refreshed.refreshed) calibratedAny = true;
        }
      }

      if (calibratedAny) {
        poolSnapshot = await bridge.getPoolSnapshot(quotaLedger, nowMs, {
          queryFastUsage: options.queryFastUsage,
        });
      }
    }

    // Authoritative kick / cross-region / circuit-break check uses confirmedSpent only
    const decision = quotaLedger.resolveRouteWithQuota(primary, fallbacks, poolSnapshot, {
      freeFallback,
      confirmedOnly: true,
      dryRun: options.dryRunFinal,
      nowMs,
    });
    return { decision, poolSnapshot };
  };

  const syncAccountLimits = async (cfg: ObjectiveRouterPluginConfig): Promise<void> => {
    const restoreIntents: RestoreAccountIntent[] = [];
    for (const region of ['cn', 'global'] as const) {
      const limits = cfg.accountLimits[region] ?? {};
      for (const [accountId, limit] of Object.entries(limits)) {
        if (typeof limit !== 'number' || !Number.isFinite(limit)) continue;
        const res = quotaLedger.updateAccountLimit(region, accountId, limit);
        restoreIntents.push(...res.rolloverRestoreIntents, ...res.restoreIntents);
      }
    }
    if (restoreIntents.length > 0) {
      await applyRestoreIntents(restoreIntents);
      ledgerStore.scheduleSave(quotaLedger);
    }
  };

  // Load persisted ledger on boot, then sync configured limits
  void (async () => {
    const rolloverIntents = await ledgerStore.loadInto(quotaLedger);
    await syncAccountLimits(resolvePlainConfig(rawConfig));
    if (rolloverIntents.length > 0) {
      await applyRestoreIntents(rolloverIntents);
      ledgerStore.scheduleSave(quotaLedger);
    }
  })();

  const isSessionManaged = (agent: AgentLike | undefined): boolean => {
    if (!agent?.session?.id) return false;
    const cfg = resolvePlainConfig(rawConfig);
    if (!cfg.enabled) return false;

    const origin = agent.session.header?.origin;
    if (origin === 'subagent' && !cfg.routeSubagents) {
      return false;
    }

    const presetRegistry = ctx.get('agentPresets');
    const resolvedPreset =
      (agent.ctx && presetRegistry?.composedPreset?.(agent.ctx)) ??
      agent.session.header?.agentPreset;
    if (resolvedPreset && cfg.excludedPresets.includes(resolvedPreset)) {
      return false;
    }
    return true;
  };

  const enrichMultiplier = (selection: ModelSelection): ModelSelection => {
    if (selection.creditMultiplier !== undefined) return selection;
    const multiplier = bridge.resolveModelMultiplier(selection.provider, selection.model);
    return multiplier === undefined ? selection : { ...selection, creditMultiplier: multiplier };
  };

  const validateAndSelectModel = async (
    agent: AgentLike,
    selection: ModelSelection,
  ): Promise<boolean> => {
    if (!agent.model) return false;
    let effectiveEffort: ReasoningEffortId | undefined = selection.reasoningEffort;
    try {
      const info = await ctx.llm.resolveModelInfo(selection.provider, selection.model);
      if (effectiveEffort !== undefined) {
        const supported = info.reasoning?.efforts?.map((e) => e.id) ?? [];
        if (supported.length > 0 && !supported.includes(effectiveEffort)) {
          effectiveEffort =
            (info.reasoning?.defaultEffort as ReasoningEffortId | undefined) ??
            (supported[0] as ReasoningEffortId | undefined);
        }
      }
    } catch {
      return false;
    }

    lastRouterSelectedBySession.set(agent.session.id, {
      provider: selection.provider,
      model: selection.model,
    });

    const current = agent.model.current();
    if (
      current &&
      current.provider === selection.provider &&
      current.model === selection.model &&
      current.reasoningEffort === effectiveEffort
    ) {
      return true;
    }

    agent.model.select({
      provider: selection.provider,
      model: selection.model,
      ...(effectiveEffort !== undefined ? { reasoningEffort: effectiveEffort } : {}),
    });
    return true;
  };

  const selectTierModel = async (
    agent: AgentLike,
    tier: RouterTier,
    reasonSummary: string,
    score?: number,
    reasons: string[] = [],
    options: { preferFallback?: boolean } = {},
  ): Promise<void> => {
    const cfg = resolvePlainConfig(rawConfig);
    const tierCfg = cfg.tiers[tier] ?? cfg.tiers.L2 ?? cfg.tiers.L1;
    const freeFallback = enrichMultiplier(cfg.tiers.L1.primary);

    const configuredPrimary = enrichMultiplier(tierCfg.primary);
    const configuredFallbacks = tierCfg.fallbacks.map(enrichMultiplier);
    let primary = configuredPrimary;
    let fallbacks = [
      ...configuredFallbacks,
      ...cfg.tiers.L1.fallbacks.map(enrichMultiplier),
      freeFallback,
    ];

    if (options.preferFallback) {
      const distinctIdx = configuredFallbacks.findIndex(
        (fb) => fb.provider !== configuredPrimary.provider || fb.model !== configuredPrimary.model,
      );
      if (distinctIdx >= 0) {
        primary = configuredFallbacks[distinctIdx];
        const remainingTierFallbacks = configuredFallbacks.filter((_, idx) => idx !== distinctIdx);
        fallbacks = [
          ...remainingTierFallbacks,
          ...cfg.tiers.L1.fallbacks
            .map(enrichMultiplier)
            .filter((fb) => fb.provider !== primary.provider || fb.model !== primary.model),
          configuredPrimary,
          freeFallback,
        ];
      }
    }

    const { decision } = await resolveRouteSafely(primary, fallbacks, freeFallback);

    if (decision.rolloverRestoreIntents.length > 0) {
      await applyRestoreIntents(decision.rolloverRestoreIntents);
    }
    for (const suspendIntent of decision.suspendActions) {
      const mut = await bridge.suspendAccount(suspendIntent.region, suspendIntent.accountId);
      pushAudit({
        kind: 'pool',
        sessionId: agent.session.id,
        reasons: [suspendIntent.reason],
        message: mut.applied
          ? `临时退池：${suspendIntent.region}/${suspendIntent.accountName}`
          : mut.blockedEmptyPool
            ? `拒绝移空池：${suspendIntent.region}/${suspendIntent.accountName}（已触发跨区/降级）`
            : `退池跳过：${suspendIntent.region}/${suspendIntent.accountName}`,
      });
    }

    const candidateList: ModelSelection[] = [decision.selection, ...fallbacks];
    let selected: ModelSelection | undefined;
    for (const candidate of candidateList) {
      if (await validateAndSelectModel(agent, candidate)) {
        selected = candidate;
        break;
      }
    }

    if (selected) {
      pushAudit({
        kind: decision.action === 'allow' ? 'route' : 'quota',
        sessionId: agent.session.id,
        toTier: tier,
        ...(score !== undefined ? { score } : {}),
        provider: selected.provider,
        model: selected.model,
        reasons: [...reasons, decision.reason],
        message: `${reasonSummary} -> ${tier} (${selected.provider}/${selected.model})`,
      });
      ledgerStore.scheduleSave(quotaLedger);
    }
  };

  // Config hot-update watcher
  ctx.effect(
    () =>
      ctx.on('loader/volatile-update', () => {
        const cfg = resolvePlainConfig(rawConfig);
        detector.updateConfig(toDetectorPatch(cfg.detector));
        void syncAccountLimits(cfg);
      }),
    'dsh-objective-router: volatile-update',
  );

  // Agent lifecycle tracking
  ctx.effect(
    () =>
      ctx.on('agent/created', ({ agent }: { agent: AgentLike }) => {
        if (agent?.session?.id) {
          agentsBySession.set(agent.session.id, agent);
        }
      }),
    'dsh-objective-router: agent/created',
  );

  ctx.effect(
    () =>
      ctx.on('agent/disposed', ({ agent }: { agent: AgentLike }) => {
        const id = agent?.session?.id;
        if (id && agentsBySession.get(id) === agent) {
          agentsBySession.delete(id);
        }
      }),
    'dsh-objective-router: agent/disposed',
  );

  ctx.effect(
    () =>
      ctx.on('session/disposed', (sessionOrPayload: any) => {
        const id = sessionOrPayload?.id ?? sessionOrPayload?.sessionId;
        if (typeof id === 'string') {
          agentsBySession.delete(id);
          lockedTierBySession.delete(id);
          lastRouterSelectedBySession.delete(id);
          manualOverrideBySession.delete(id);
          lastTurnErroredSessions.delete(id);
          stepBuffers.delete(id);
          detector.resetSession(id);
        }
      }),
    'dsh-objective-router: session/disposed',
  );

  // User prompt intake: strict sourceKind === 'user' filter
  ctx.effect(
    () =>
      ctx.on(
        'agent/inbox/inserted',
        async ({ agent, message }: { agent: AgentLike; message?: { source?: { kind?: string } } }) => {
          const sessionId = agent?.session?.id;
          if (!sessionId) return;
          agentsBySession.set(sessionId, agent);
          if (!isSessionManaged(agent)) return;

          const sourceKind = message?.source?.kind ?? 'unknown';
          const decision = detector.onUserMessage(sessionId, { sourceKind });
          if (sourceKind !== 'user') return;

          const currentSel = agent.model?.current();
          const lastRouterSel = lastRouterSelectedBySession.get(sessionId);
          if (
            !manualOverrideBySession.has(sessionId) &&
            lastRouterSel &&
            currentSel &&
            (currentSel.provider !== lastRouterSel.provider || currentSel.model !== lastRouterSel.model)
          ) {
            manualOverrideBySession.set(sessionId, {
              provider: currentSel.provider,
              model: currentSel.model,
              setAtMs: Date.now(),
            });
            pushAudit({
              kind: 'action',
              sessionId,
              provider: currentSel.provider,
              model: currentSel.model,
              reasons: ['manual_model_detected_on_inbox'],
              message: `检测到用户手动选模 (${currentSel.provider}/${currentSel.model})，跳过 L1 重置`,
            });
          }

          const activeManualOverride = manualOverrideBySession.get(sessionId);
          if (activeManualOverride) {
            lastTurnErroredSessions.delete(sessionId);
            pushAudit({
              kind: 'route',
              sessionId,
              provider: activeManualOverride.provider,
              model: activeManualOverride.model,
              reasons: [...decision.reasons, 'manual_override_preserved'],
              message: `尊重用户手动选模 (${activeManualOverride.provider}/${activeManualOverride.model})，保持当前模型`,
            });
            return;
          }

          const targetTier = lockedTierBySession.get(sessionId) ?? decision.toTier;
          const hadL1Error =
            decision.fromTier === 'L1' &&
            targetTier === 'L1' &&
            !lockedTierBySession.has(sessionId) &&
            lastTurnErroredSessions.has(sessionId);
          lastTurnErroredSessions.delete(sessionId);

          let preferFallback = false;
          if (hadL1Error) {
            const cfg = resolvePlainConfig(rawConfig);
            const l1Primary = cfg.tiers.L1.primary;
            preferFallback = cfg.tiers.L1.fallbacks.some(
              (fb) => fb.provider !== l1Primary.provider || fb.model !== l1Primary.model,
            );
          }

          await selectTierModel(
            agent,
            targetTier,
            lockedTierBySession.has(sessionId)
              ? '用户消息（手动锁档）'
              : preferFallback
                ? 'L1 上轮异常结束，尝试 fallback'
                : '新用户轮次回归 L1',
            0,
            preferFallback ? [...decision.reasons, 'l1_error_prefer_fallback'] : decision.reasons,
            { preferFallback },
          );
        },
      ),
    'dsh-objective-router: inbox filter',
  );

  // Read-only tool execution observer (distinguishes PTC sub-calls via exec.parent === undefined)
  ctx.effect(
    () =>
      ctx.on('tools/result', (exec: any, result: any) => {
        const agent: AgentLike | undefined = exec?.agent;
        const sessionId = agent?.session?.id;
        if (!sessionId || !isSessionManaged(agent)) return;
        const buf = getStepBuffer(sessionId);
        if (typeof exec.callId === 'string') {
          buf.seenCallIds.add(exec.callId);
        }
        buf.tools.push({
          toolName: String(exec?.name ?? 'unknown'),
          arguments: exec?.arguments,
          isTopLevel: exec?.parent === undefined,
          isError: Boolean(result?.isError),
          errorCode: result?.isError ? result?.error?.info?.code : undefined,
          errorMessage: result?.isError ? result?.error?.message : undefined,
        });
      }),
    'dsh-objective-router: tools/result',
  );

  // Session event stream for assistant text, fallback tool tracking, and step/end decisions
  ctx.effect(
    () =>
      ctx.on('session/event', async (session: any, event: any) => {
        const sessionId: string | undefined = session?.id;
        if (!sessionId) return;
        const agent = agentsBySession.get(sessionId);
        if (!agent || !isSessionManaged(agent)) return;

        if (event?.type === 'model/selection') {
          const rawSel = event?.data?.selection ?? event?.data ?? agent.model?.current();
          const provider = typeof rawSel?.provider === 'string' ? rawSel.provider : undefined;
          const model = typeof rawSel?.model === 'string' ? rawSel.model : undefined;
          if (provider && model) {
            const lastRouterSel = lastRouterSelectedBySession.get(sessionId);
            if (!lastRouterSel || lastRouterSel.provider !== provider || lastRouterSel.model !== model) {
              manualOverrideBySession.set(sessionId, { provider, model, setAtMs: Date.now() });
              pushAudit({
                kind: 'action',
                sessionId,
                provider,
                model,
                reasons: ['manual_model_selection'],
                message: `检测到用户手动选模 (${provider}/${model})，暂停自动路由覆盖`,
              });
            }
          }
          return;
        }

        if (event?.type === 'assistant/message') {
          const buf = getStepBuffer(sessionId);
          const text = extractTextFromAssistantMessage(event.data?.message);
          if (text.length > 0) buf.textParts.push(text);
          if (event.data?.usage) buf.usage = event.data.usage as TokenUsage;
          return;
        }

        if (event?.type === 'tool/call') {
          const buf = getStepBuffer(sessionId);
          if (typeof event.data?.callId === 'string') {
            buf.rawToolCalls.set(event.data.callId, {
              name: String(event.data.name ?? 'unknown'),
              arguments: String(event.data.arguments ?? ''),
            });
          }
          return;
        }

        if (event?.type === 'tool/result') {
          const buf = getStepBuffer(sessionId);
          const toolCallId: string | undefined = event.data?.message?.toolCallId;
          if (toolCallId && buf.seenCallIds.has(toolCallId)) return;
          if (toolCallId) buf.seenCallIds.add(toolCallId);
          const rawCall = toolCallId ? buf.rawToolCalls.get(toolCallId) : undefined;
          buf.tools.push({
            toolName: rawCall?.name ?? String(event.data?.message?.toolName ?? 'unknown'),
            arguments: rawCall?.arguments,
            isTopLevel: true,
            isError: Boolean(event.data?.message?.isError),
            errorCode: event.data?.error?.code,
            errorMessage: event.data?.error?.reason,
          });
          return;
        }

        if (event?.type === 'step/end') {
          const buf = getStepBuffer(sessionId);
          stepBuffers.delete(sessionId);
          const decision = detector.onStepEnd(sessionId, {
            assistantText: buf.textParts.join('\n'),
            tools: buf.tools,
            usage: buf.usage,
          });

          const nonCacheTokens = computeNonCacheReadTokens(buf.usage);
          const currentSel = agent.model?.current();
          const currentRegion = currentSel ? providerToRegion(currentSel.provider) : undefined;
          if (currentRegion && nonCacheTokens >= 15_000) {
            void refreshAndApplyRestores(currentRegion);
          }

          const manualOverride = manualOverrideBySession.get(sessionId);
          const lockedTier = lockedTierBySession.get(sessionId);
          const desiredTier = lockedTier ?? decision.toTier;

          if (decision.action === 'escalate' && !lockedTier && !manualOverride) {
            pushAudit({
              kind: 'escalate',
              sessionId,
              fromTier: decision.fromTier,
              toTier: decision.toTier,
              score: decision.score,
              reasons: decision.reasons,
              message: `探针升档 ${decision.fromTier} -> ${decision.toTier}（score=${decision.score}）`,
            });
            await selectTierModel(
              agent,
              desiredTier,
              `探针升档 ${decision.fromTier}->${decision.toTier}`,
              decision.score,
              decision.reasons,
            );
          } else if (
            !manualOverride &&
            currentSel &&
            currentRegion &&
            (bridge.resolveModelMultiplier(currentSel.provider, currentSel.model) ?? 0) > 0
          ) {
            // If currently on a paid model, check if active account hit daily cap
            const poolSnapshot = await bridge.getPoolSnapshot(quotaLedger, Date.now(), {
              queryFastUsage: false,
            });
            const activeAccId = poolSnapshot[currentRegion]?.activeAccountId;
            if (activeAccId && quotaLedger.isAccountCapped(currentRegion, activeAccId)) {
              await selectTierModel(agent, desiredTier, '当前账号触顶触发步骤级联切换');
            }
          }
          return;
        }

        if (event?.type === 'turn/end') {
          const reasonKind = event?.data?.reason?.kind ?? event?.reason?.kind;
          if (reasonKind === 'error') {
            lastTurnErroredSessions.add(sessionId);
          } else {
            lastTurnErroredSessions.delete(sessionId);
          }
          ledgerStore.scheduleSave(quotaLedger);
        }
      }),
    'dsh-objective-router: session/event',
  );

  // Fail-open llm/stream observer (compatible with dsh-ops read-dedup.js)
  ctx.effect(
    () =>
      ctx.on('llm/stream', async function* (options: any, next: () => AsyncIterable<any>) {
        // 1. Pass auxiliary requests (compaction / session-title) straight through
        if (options?.purpose) {
          yield* next();
          return;
        }

        const cfg = resolvePlainConfig(rawConfig);
        if (!cfg.enabled) {
          yield* next();
          return;
        }

        // 2. Read-only access to frozen options; optional hard-stop gate only when opted in
        const region = typeof options?.provider === 'string' ? providerToRegion(options.provider) : undefined;
        const multiplier =
          typeof options?.provider === 'string' && typeof options?.model === 'string'
            ? (bridge.resolveModelMultiplier(options.provider, options.model) ?? 0)
            : 0;

        if (cfg.hardBudgetStopEnabled && region && multiplier > 0) {
          const freeFallback = enrichMultiplier(cfg.tiers.L1.primary);
          const { decision: check } = await resolveRouteSafely(
            {
              provider: options.provider,
              model: options.model,
              creditMultiplier: multiplier,
            },
            [...cfg.tiers.L2.fallbacks.map(enrichMultiplier), freeFallback],
            freeFallback,
            { queryFastUsage: false, dryRunFinal: true },
          );
          if (check.action === 'downgrade_to_free') {
            pushAudit({
              kind: 'quota',
              sessionId: options.sessionId,
              provider: options.provider,
              model: options.model,
              reasons: [check.reason],
              message: `llm/stream 硬熔断拦截高倍率请求：${options.provider}/${options.model}`,
            });
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: {
                  code: 'OBJECTIVE_ROUTER_BUDGET_EXCEEDED',
                  message: check.reason,
                },
              },
            };
            return;
          }
        }

        // 3. Always stream and yield every chunk verbatim so dsh-ops read-dedup observes finish/usage
        for await (const chunk of next()) {
          if (chunk?.type === 'usage' && region && multiplier > 0) {
            const snap = await bridge.getPoolSnapshot(quotaLedger, Date.now(), {
              queryFastUsage: false,
            });
            const activeAccId = snap[region]?.activeAccountId;
            if (activeAccId) {
              quotaLedger.recordInFlightUsage(
                region,
                activeAccId,
                chunk.usage as TokenUsage,
                multiplier,
              );
              ledgerStore.scheduleSave(quotaLedger);
            }
          }

          if (
            chunk?.type === 'finish' &&
            chunk?.reason?.kind === 'error' &&
            region &&
            /credit|quota|429|rate/i.test(
              `${chunk.reason.failure?.code ?? ''} ${chunk.reason.failure?.message ?? ''}`,
            )
          ) {
            void refreshAndApplyRestores(region, { force: true });
          }

          yield chunk;
        }
      }),
    'dsh-objective-router: llm/stream observer',
  );

  // Build runtime state payload shared by HTTP /runtime & /objroute command
  const buildRuntimePayload = async () => {
    const cfg = resolvePlainConfig(rawConfig);
    const poolSnapshot = await bridge.getPoolSnapshot(quotaLedger);
    const multipliers = bridge.getCatalogMultipliers();

    const buildRegionRows = (region: WorkBuddyRegion) => {
      const regionSnap = poolSnapshot[region];
      const activeId = regionSnap?.activeAccountId;
      const suspendedSet = new Set(quotaLedger.getSuspendedAccountIds(region));
      const accounts = (regionSnap?.accounts ?? []).map((acc) => {
        const ledger = quotaLedger.getAccountLedger(region, acc.accountId);
        const configuredLimit = cfg.accountLimits[region]?.[acc.accountId];
        const dailyLimit = ledger?.dailyLimit ?? configuredLimit ?? 0;
        const confirmedSpent = ledger?.confirmedSpent ?? 0;
        const estimatedInFlight = ledger?.estimatedInFlight ?? 0;
        const effectiveSpent = quotaLedger.getEffectiveSpent(region, acc.accountId);
        const remaining =
          dailyLimit > 0 ? Math.max(0, Math.round((dailyLimit - effectiveSpent) * 1000) / 1000) : null;
        return {
          accountId: acc.accountId,
          accountName: acc.accountName,
          inPool: acc.inPool,
          isActive: acc.accountId === activeId,
          inCooldown: acc.inCooldown === true,
          cooldownReason: acc.cooldownReason,
          suspendedByRouter: suspendedSet.has(acc.accountId),
          balance: acc.balance ?? ledger?.lastKnownBalance ?? null,
          dailyLimit,
          confirmedSpent,
          estimatedInFlight,
          effectiveSpent,
          remaining,
          capped: quotaLedger.isAccountCapped(region, acc.accountId),
        };
      });

      return {
        region,
        activeAccountId: activeId ?? null,
        lastCreditsFetchedAtMs: bridge.getLastCreditsFetchedAt(region) ?? null,
        suspendedAccountIds: [...suspendedSet],
        accounts,
      };
    };

    return {
      ok: true,
      dayKey: quotaLedger.getCurrentDayKey(),
      enabled: cfg.enabled,
      autoRotatePool: cfg.autoRotatePool,
      dshHomeDir,
      ledgerFilePath: ledgerStore.filePath,
      regions: {
        cn: buildRegionRows('cn'),
        global: buildRegionRows('global'),
      },
      catalogMultipliers: multipliers,
      activeSessions: detector.getAllSnapshots().map((s) => ({
        sessionId: s.sessionId,
        currentTier: s.currentTier,
        lockedTier: lockedTierBySession.get(s.sessionId) ?? null,
        manualOverride: manualOverrideBySession.get(s.sessionId) ?? null,
        hysteresisLocked: s.hysteresisLocked,
        thrashScore: s.thrashScore,
        topLevelSteps: s.topLevelSteps,
        consecutiveReadOnlySteps: s.consecutiveReadOnlySteps,
        consecutiveGuiSteps: s.consecutiveGuiSteps,
        effectiveWriteCount: s.effectiveWriteCount,
      })),
      auditLogs: auditLogs.slice(0, 20),
    };
  };

  // Optional loopback HTTP routes on host webServer
  ctx.inject(['webServer'], (webCtx) => {
    const server: WebServerServiceLike | undefined = webCtx.get('webServer');
    if (!server) return;
    webServerRef = server;

    webCtx.effect(
      () =>
        server.register({
          kind: 'exact',
          path: RUNTIME_PATH,
          handler: async (req, res) => {
            if (!isRequestLoopback(req)) {
              writeJson(res, 403, { ok: false, error: 'loopback-only' });
              return;
            }
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              writeJson(res, 405, { ok: false, error: 'method-not-allowed' });
              return;
            }
            const payload = await buildRuntimePayload();
            writeJson(res, 200, payload);
          },
        }),
      'dsh-objective-router: runtime route',
    );

    webCtx.effect(
      () =>
        server.register({
          kind: 'exact',
          path: ACTION_PATH,
          handler: async (req, res) => {
            if (!isRequestLoopback(req)) {
              writeJson(res, 403, { ok: false, error: 'loopback-only' });
              return;
            }
            if (req.method !== 'POST') {
              writeJson(res, 405, { ok: false, error: 'method-not-allowed' });
              return;
            }
            let body: Record<string, unknown>;
            try {
              body = await readJsonBody(req);
            } catch (error) {
              writeJson(res, 400, {
                ok: false,
                error: error instanceof Error ? error.message : 'invalid-json',
              });
              return;
            }

            const action = String(body.action ?? '');
            if (action === 'refresh_credits') {
              const targetRegions: WorkBuddyRegion[] =
                body.region === 'cn' || body.region === 'global'
                  ? [body.region]
                  : ['cn', 'global'];
              const results: Record<string, unknown> = {};
              for (const r of targetRegions) {
                results[r] = await refreshAndApplyRestores(r, { force: true });
              }
              await ledgerStore.flush(quotaLedger);
              pushAudit({
                kind: 'action',
                reasons: ['manual_refresh_credits'],
                message: `手动刷新余额 (${targetRegions.join(', ')})`,
              });
              writeJson(res, 200, { ok: true, results, runtime: await buildRuntimePayload() });
              return;
            }

            if (action === 'restore_account') {
              const region: WorkBuddyRegion = body.region === 'global' ? 'global' : 'cn';
              const accountId = String(body.accountId ?? '');
              if (!accountId) {
                writeJson(res, 400, { ok: false, error: 'accountId required' });
                return;
              }
              const mut = await bridge.restoreAccount(region, accountId, { force: true });
              quotaLedger.clearSuspended(region, accountId);
              await ledgerStore.flush(quotaLedger);
              pushAudit({
                kind: 'action',
                reasons: ['manual_restore_account'],
                message: `手动恢复入池：${region}/${accountId}`,
              });
              writeJson(res, 200, { ok: true, mutation: mut, runtime: await buildRuntimePayload() });
              return;
            }

            if (action === 'reset_account_usage') {
              const region: WorkBuddyRegion = body.region === 'global' ? 'global' : 'cn';
              const accountId = String(body.accountId ?? '');
              if (!accountId) {
                writeJson(res, 400, { ok: false, error: 'accountId required' });
                return;
              }
              const resetRes = quotaLedger.resetAccountUsage(region, accountId);
              await applyRestoreIntents([...resetRes.rolloverRestoreIntents, ...resetRes.restoreIntents]);
              await ledgerStore.flush(quotaLedger);
              pushAudit({
                kind: 'action',
                reasons: ['manual_reset_account_usage'],
                message: `手动清零今日消耗：${region}/${accountId}`,
              });
              writeJson(res, 200, { ok: true, ledger: resetRes.ledger, runtime: await buildRuntimePayload() });
              return;
            }

            if (action === 'lock_session_tier') {
              const sessionId = String(body.sessionId ?? '');
              const tier = body.tier as RouterTier;
              if (!sessionId || (tier !== 'L1' && tier !== 'L2' && tier !== 'L3')) {
                writeJson(res, 400, { ok: false, error: 'sessionId and tier (L1|L2|L3) required' });
                return;
              }
              lockedTierBySession.set(sessionId, tier);
              manualOverrideBySession.delete(sessionId);
              const agent = agentsBySession.get(sessionId);
              if (agent) {
                await selectTierModel(agent, tier, `手动锁定档位 ${tier}`);
              }
              pushAudit({
                kind: 'action',
                sessionId,
                toTier: tier,
                reasons: ['manual_lock_tier'],
                message: `手动锁定会话 ${sessionId} 至 ${tier}`,
              });
              writeJson(res, 200, { ok: true, runtime: await buildRuntimePayload() });
              return;
            }

            if (action === 'unlock_session_tier') {
              const sessionId = String(body.sessionId ?? '');
              if (!sessionId) {
                writeJson(res, 400, { ok: false, error: 'sessionId required' });
                return;
              }
              lockedTierBySession.delete(sessionId);
              manualOverrideBySession.delete(sessionId);
              lastRouterSelectedBySession.delete(sessionId);
              pushAudit({
                kind: 'action',
                sessionId,
                reasons: ['manual_unlock_tier'],
                message: `解除会话 ${sessionId} 手动档位锁定`,
              });
              writeJson(res, 200, { ok: true, runtime: await buildRuntimePayload() });
              return;
            }

            writeJson(res, 400, { ok: false, error: `unknown action "${action}"` });
          },
        }),
      'dsh-objective-router: action route',
    );
  });

  // Official slash command `/objroute` via @deepseek-ai/dsh-commands
  ctx.inject(['commands'], (cmdCtx) => {
    const commands: CommandsServiceLike | undefined = cmdCtx.get('commands');
    if (!commands?.register) return;
    cmdCtx.effect(
      () =>
        commands.register({
          name: 'objroute',
          description: '查看客观路由状态、锁定/解锁档位或刷新 WorkBuddy 额度',
          input: { hint: 'status | lock L1|L2|L3 | unlock | refresh | reset <cn|global> <accountId>' },
          handler: async ({ agent, rawInput }) => {
            const parts = rawInput.trim().split(/\s+/).filter(Boolean);
            const sub = (parts[0] ?? 'status').toLowerCase();
            const sessionId = agent?.session?.id;

            if (sub === 'status') {
              const runtime = await buildRuntimePayload();
              const sessionSnap = sessionId ? detector.getSnapshot(sessionId) : undefined;
              const locked = sessionId ? lockedTierBySession.get(sessionId) : undefined;
              const manualOverride = sessionId ? manualOverrideBySession.get(sessionId) : undefined;
              const cnSummary = runtime.regions.cn.accounts
                .map((a) => `${a.accountName}:${a.effectiveSpent}/${a.dailyLimit || '∞'}(bal=${a.balance ?? '-'})`)
                .join(', ');
              const globalSummary = runtime.regions.global.accounts
                .map((a) => `${a.accountName}:${a.effectiveSpent}/${a.dailyLimit || '∞'}(bal=${a.balance ?? '-'})`)
                .join(', ');
              return {
                kind: 'success',
                text: [
                  `客观路由 (${runtime.dayKey}) | 总开关=${runtime.enabled ? '开' : '关'} | 自动退池=${runtime.autoRotatePool ? '开' : '关'}`,
                  sessionId
                    ? `当前会话: tier=${locked ?? sessionSnap?.currentTier ?? 'L1'}${locked ? ' (已锁)' : ''}${manualOverride ? ` [手动选模=${manualOverride.provider}/${manualOverride.model}]` : ''}, score=${sessionSnap?.thrashScore ?? 0}, steps=${sessionSnap?.topLevelSteps ?? 0}`
                    : '当前会话: 未知',
                  `CN: ${cnSummary || '无账号'}`,
                  `Global: ${globalSummary || '无账号'}`,
                ].join('\n'),
              };
            }

            if (sub === 'lock') {
              const tier = (parts[1] ?? '').toUpperCase() as RouterTier;
              if (!sessionId || (tier !== 'L1' && tier !== 'L2' && tier !== 'L3')) {
                return { kind: 'error', text: '用法: /objroute lock L1|L2|L3' };
              }
              lockedTierBySession.set(sessionId, tier);
              manualOverrideBySession.delete(sessionId);
              agentsBySession.set(sessionId, agent);
              await selectTierModel(agent, tier, `斜杠命令锁定 ${tier}`);
              return { kind: 'success', text: `已将当前会话锁定至 ${tier}` };
            }

            if (sub === 'unlock') {
              if (!sessionId) return { kind: 'error', text: '无法识别当前会话' };
              lockedTierBySession.delete(sessionId);
              manualOverrideBySession.delete(sessionId);
              lastRouterSelectedBySession.delete(sessionId);
              return { kind: 'success', text: '已解除当前会话档位锁定与手动选模覆盖' };
            }

            if (sub === 'refresh') {
              await Promise.all([
                refreshAndApplyRestores('cn', { force: true }),
                refreshAndApplyRestores('global', { force: true }),
              ]);
              await ledgerStore.flush(quotaLedger);
              return { kind: 'success', text: '已触发 CN 与 Global 额度刷新与对账' };
            }

            if (sub === 'reset') {
              const region = parts[1];
              const accountId = parts[2];
              if ((region !== 'cn' && region !== 'global') || !accountId) {
                return { kind: 'error', text: '用法: /objroute reset <cn|global> <accountId>' };
              }
              const res = quotaLedger.resetAccountUsage(region, accountId);
              await applyRestoreIntents([...res.rolloverRestoreIntents, ...res.restoreIntents]);
              await ledgerStore.flush(quotaLedger);
              return { kind: 'success', text: `已清零 ${region}/${accountId} 今日统计` };
            }

            return { kind: 'error', text: `未知子命令 "${sub}"` };
          },
        }),
      'dsh-objective-router: /objroute command',
    );
  });

  // Flush ledger cleanly on plugin unload
  ctx.effect(
    () => () => {
      void ledgerStore.dispose(quotaLedger);
    },
    'dsh-objective-router: ledger flush',
  );
}
